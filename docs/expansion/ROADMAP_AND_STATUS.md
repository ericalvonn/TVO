# Roadmap and status

Statuses: Not Started, Awaiting Approval, In Progress, Implemented, Tested, Blocked, Approved, Merged, Deployed. Code written is not done; code complete, staging-ready and production-ready are separate.

## Where work stopped (2026-12-28, end of Phase 9 build)

- **Approved:** the Phase 9 plan ("Approve Phase 9 plan", 2026-12-28).
- **Done, on `claude/inspiring-mayer-328hsl`:**
  - end-to-end tests of the 8 flows, with a CI job on pull requests;
  - the local setup fixes;
  - the security, accessibility and performance re-runs;
  - the provider readiness table in the runbook;
  - the launch blockers list below.
- **Found and fixed separately:** two accessibility bugs (see "Bugs found in Phase 9"), approved and fixed in pull request #7. A third came to light during that fix: hidden labels in the same table were visible.
- **Not done:** branch cleanup (decision 2 is unanswered); the keyboard check wasn't re-run.
- **Next task:** Erica reviews the Phase 9 pull request (not merged without her approval). She decides on the two bug fixes and answers "Decisions needed". Phase 10 waits for her approval and her accounts.

## Phase 9 status

| Item                                                               | Status                                                                     |
| ------------------------------------------------------------------ | -------------------------------------------------------------------------- |
| End-to-end harness and 8 flows (13 tests incl. 390px)              | Tested (local, 3 runs from fresh data); CI run pending on the pull request |
| `.env.example` and README run steps                                | Tested (clean copy, fresh database, API ready with no errors)              |
| Row-security check in the CI summary                               | Tested locally (80/80); CI run pending                                     |
| Security suites re-run (RLS matrix, route sweep, CSRF, least-data) | Tested: 2,507 tests pass                                                   |
| Accessibility audit re-run                                         | Tested: 350 screens, 0 axe violations, 4 problems on 3 screens (below)     |
| Performance check re-run                                           | Tested: all within budget                                                  |
| Provider readiness list (`docs/launch-runbook.md` step 3)          | Implemented                                                                |
| Launch blockers list                                               | Implemented (below)                                                        |
| Branch cleanup                                                     | Awaiting Approval (decision 2)                                             |
| Keyboard check re-run                                              | Not Started                                                                |

## Bugs found in Phase 9 (fixes approved 2026-12-28; in pull request #7, not merged)

1. **The portal's giving page has no main heading** (`apps/portal/app/[org]/give/page.tsx`), at both widths. Screen-reader users land on a page without an h1. Booking and events pages have a visually hidden h1. **Proposed fix:** the same visually hidden heading, "Give to {organization}".
2. **The studio's organization page scrolls sideways on phones** when the organization has assistants or extras (`apps/dashboard/components/StudioProducts.tsx`, added in the pricing update). Its table lacks the `pb-table--stack` class and cell labels that every other table uses. **Proposed fix:** add both.

Neither touches data or permissions. A third observation is not a bug: receipts show dates in the reader's own time zone, so the tests now run in Central Time.

## Launch blockers (platform)

Kept current; nothing here is done until it is checked off.

| #   | Blocker                                                                           | Who                         | Status                                  |
| --- | --------------------------------------------------------------------------------- | --------------------------- | --------------------------------------- |
| 1   | Railway staging: project, database, three services, variables (runbook steps 1–5) | Erica, then Claude verifies | Not Started                             |
| 2   | Resend domain verified and a sign-in link received in staging                     | Erica                       | Not Started                             |
| 3   | Storage bucket: one upload and download in staging                                | Erica                       | Not Started                             |
| 4   | Stripe test mode: one payment, refund and both webhooks in staging                | Erica                       | Not Started                             |
| 5   | Stripe Connect disputes and partial refunds handled (5.18)                        | Claude, Phase 10            | Not Started                             |
| 6   | Restore drill on staging                                                          | Claude, Phase 10            | Not Started                             |
| 7   | Privacy policy and terms URLs set (the monitor alerts daily until then)           | Erica                       | Not Started                             |
| 8   | First studio admin with two-factor (runbook step 6)                               | Erica                       | Not Started                             |
| 9   | Screen reader pass with a person (launch checklist)                               | Erica                       | Not Started                             |
| 10  | The two Phase 9 accessibility bugs fixed                                          | Claude                      | Tested, in pull request #7 (not merged) |
| 11  | Every expansion phase (10–19) that the brief makes a launch requirement           | —                           | Not Started (see decision 6)            |
| 12  | Live payments turned on (a separate approval)                                     | Erica                       | Not Started                             |

## Repository and branch status

| Branch                              | State                                        | Contents                                                                                                  | Recommendation                                                                                                       |
| ----------------------------------- | -------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| `main`                              | Default, protected; `6e113fc`                | Phases 0–8 (#2), runbook (#3), pricing update (#4), runbook fix (#5)                                      | Baseline for all expansion work                                                                                      |
| `claude/website-development-ad9ip8` | Fully merged into `main` (5 behind)          | Old default branch                                                                                        | Delete (needs approval)                                                                                              |
| `claude/pricing-2026-12`            | Fully merged (#4)                            | Pricing update                                                                                            | Delete (needs approval)                                                                                              |
| `claude/inspiring-mayer-328hsl`     | This session's branch                        | These tracking documents                                                                                  | Open a PR for the docs when Erica asks                                                                               |
| `claude/eager-einstein-w9acx3`      | 1 ahead, 5 behind; **conflicts with `main`** | A second fix for the booking time-zone test, from a separate session; the fix in `main` already covers it | Delete (needs approval); don't merge                                                                                 |
| `ericalvonn-patch-1`                | 1 ahead, 30 behind; merges cleanly           | `.claude/skills/my-skill/SKILL.md` containing one blank line                                              | Don't merge; delete if unused (Erica's call)                                                                         |
| `ericalvonn-stunning-telegram`      | 2 ahead, 30 behind; merges cleanly           | An `agents-md` skill (SKILL.md, SPEC.md, SOURCES.md) under `.github/skills/`                              | Don't merge. Claude Code reads skills from `.claude/skills/`, so if Erica wants it used, move it there in its own PR |

The brief said these two branches hold the ACTS site build; they don't. The ACTS site (`sites/acts`) is already in `main`, from commit `a727e5f`.

Section 1's starting facts have changed:

- `main` is already the default and protected (approved earlier).
- The runbook is merged.
- There are 16 migrations and 80 application tables (plus 6 auth tables).

## Baseline (2026-12-28, `main` at `6e113fc`)

| Check                                              | Result                                                                                                   |
| -------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| Tests                                              | **2,507 passed, 0 failed:** database 2,215 · API 212 · providers 75 · UI 5                               |
| Lint (ESLint)                                      | Pass                                                                                                     |
| Typecheck (8 packages)                             | Pass                                                                                                     |
| Prettier                                           | Pass                                                                                                     |
| Builds (API, dashboard, portal)                    | Pass                                                                                                     |
| Fresh database                                     | 16 migrations apply, seed loads, a second run applies none                                               |
| Row security                                       | Enabled and forced on all 80 application tables                                                          |
| `pnpm audit`                                       | No known vulnerabilities                                                                                 |
| Secret scan (full git history, common key formats) | Only AWS's documented example key in the signing test                                                    |
| Live providers                                     | None tested live (unchanged)                                                                             |
| Deployment                                         | Nothing deployed to Railway yet (unchanged; not checked from here)                                       |
| UI tests                                           | 5 unit tests; no end-to-end tests of flows. Accessibility and performance scripts exist but aren't in CI |

## Phases 0–8 assessment

- **Solid and reusable:**
  - Organizations, roles and RLS (forced everywhere, tested by a 2,000+ row matrix and a policy-speed catalog test).
  - The background job queue, provider adapters with stand-ins, and the audit log.
  - The approval patterns (roadmap, responses, campaigns, overage, products), the full export, and monitoring.
- **Thin spots that matter for the expansion:**
  - No end-to-end tests.
  - No live provider test.
  - Only one platform role (`studio_admin`, all organizations).
  - No usage ledger for AI.
  - Price history is per subscription only. There are no effective dates on `plans` or `products`; section 4's task 2 needs them.
  - `.env.example` doesn't load with the README's own steps.

## Decisions needed from Erica

1. Approve the Phase 9 plan (below).
2. Branch cleanup: delete `claude/eager-einstein-w9acx3`, `claude/website-development-ad9ip8` and `claude/pricing-2026-12`? And what should happen to `ericalvonn-patch-1` and `ericalvonn-stunning-telegram`?
3. Which ACTS site is live: the Next.js site in `sites/acts`, or WordPress on Hostinger?
4. Plan mapping questions in `AUDIT.md` (Launch roadmap, new module codes, which plans get branded domains).
5. Credit reporting: Experian business reporting is full-file (all accounts), which conflicts with opt-in only. Erica to ask D&B and Experian whether consenting-only reporting is accepted.
6. Launch timing: the brief makes all phases launch blockers. Confirm, or choose a smaller first launch.

## Revised roadmap

The order follows the brief, with these changes:

- The studio assistant role moves to the start of Phase 12, because it is the biggest security change.
- Shared foundations come first in the phase that needs them: metric functions in 13 serve 5.1, 5.7 and 5.9.
- Bureau applications start in Phase 10 because outside approval is slow.
- Parts of 5.14 and 5.15 that depend on later phases finish there.

Estimates are working days of build time for one developer (me). They exclude review time and the outside steps Erica must take.

| Phase | Work                                                                                                                                                                                                                                                                                  | Depends on                  | Estimate   | Status                               |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------- | ---------- | ------------------------------------ |
| 9     | Audit follow-through and regression base: end-to-end harness for existing flows, setup fixes, security and accessibility re-runs, provider readiness list                                                                                                                             | —                           | 4–6 days   | Tested (awaiting review and merge)   |
| 10    | Staging on Railway; live test-mode checks of email, storage, Stripe, texting, calendars, Claude; restore drill on staging; Sentry and uptime; Stripe Connect completion (5.18: disputes, partial refunds, offboarding); branded domains (5.17); **start bureau applications (Erica)** | 9; Erica's accounts and DNS | 7–10 days  | Not Started                          |
| 11    | Pricing support: price effective dates, plan mapping data, replacement-value analysis, Tool Savings (5.10), cost tracking and profitability (5.11), package builder widget (5.14, proposal step waits for 16), recommendations from existing signals (5.15), offboarding (5.16)       | 9                           | 10–14 days | Not Started                          |
| 12    | Studio assistant role and assignments; Operating Profile fill-everywhere (5.2); usage ledger and metering; DVA/DEA features (5.3); human assistant work queue (5.3a); usage-based recommendations (5.15 finish)                                                                       | 11                          | 20–28 days | Not Started                          |
| 13    | Shared metric functions; Proof Room complete (5.1: evidence kinds, readiness score, opportunities, obligations and results)                                                                                                                                                           | 12                          | 10–14 days | Not Started                          |
| 14    | Brand Vault and proofing (5.4); merchandise as a pipeline (5.8)                                                                                                                                                                                                                       | 9                           | 6–9 days   | Not Started                          |
| 15    | Website Management Center (5.5)                                                                                                                                                                                                                                                       | 10, 14; ACTS answer         | 8–12 days  | Not Started                          |
| 16    | Projects (on items and tasks), SOPs, documents and e-signature (5.6); KPIs and compliance (5.7); proposals for 5.14                                                                                                                                                                   | 13                          | 12–16 days | Not Started                          |
| 17    | Nonprofit operations (5.9)                                                                                                                                                                                                                                                            | 13, 16                      | 8–12 days  | Not Started                          |
| 18    | Financial visibility and QuickBooks (5.13); referrals (5.12)                                                                                                                                                                                                                          | 11                          | 7–10 days  | Not Started                          |
| 19    | Automation engine (5.19); credit reporting with send off (5.20)                                                                                                                                                                                                                       | 12, 16                      | 10–14 days | Not Started (5.20 send step Blocked) |

**Total:** about 102–145 working days of build time.

Phases 14 and 18 can run alongside 12–13 if Erica can review two pull requests at once.

## Phase 9 plan (approved 2026-12-28)

**Goal:** a verified, repeatable baseline, so every later phase can prove it broke nothing. It adds no new features.

### Scope

1. **End-to-end tests for existing critical flows:** add `@playwright/test`, free and open source. This is a new dev dependency, so it needs approval. The flows:
   - studio sign-in with two-factor, then creating an organization;
   - the booking widget booking an appointment, then the confirmation email;
   - event registration by a guardian for a minor;
   - a client invoice paid through the development test checkout;
   - a product proposal approved by the owner, then its invoice;
   - a Proof Room answer drafted (test drafter), then approved;
   - portal sign-in, then a message;
   - the owner's full export download.

   They run against the seeded development stack in CI on pull requests. They reuse the sign-in helpers in `scripts/a11y-audit.cjs`.

2. **Local setup fixes:**
   - quote `EMAIL_FROM` in `apps/api/.env.example`;
   - comment out the optional blank values the API rejects;
   - correct the README's run steps.
3. **Re-run the security checks:** RLS matrix, route authorization sweep, CSRF and least-data tests. Add a check that every table has forced RLS to the CI summary.
4. **Re-run accessibility and performance:** the existing `a11y-audit.cjs` and `perf-check.cjs` scripts, with results recorded in `docs/launch-checklist.md`.
5. **Live-provider readiness list:** for each of Resend, storage, Stripe, Twilio, Google, Microsoft and Claude, exactly what Erica must create (account, keys, DNS records, webhook URLs) before Phase 10. This extends the runbook rather than making a new document.
6. **Platform launch blockers:** a list in this file, kept current.
7. **Branch cleanup:** whatever Erica approves in decision 2.

### Approach and limits

- **Files:**
  - new: `e2e/` (tests and config);
  - changed: `.github/workflows/ci.yml`, `apps/api/.env.example`, `README.md`, `docs/launch-checklist.md`, `docs/launch-runbook.md`, these tracking docs;
  - `package.json` and lockfile for the one dev dependency.
- **Database and API:** no migrations, and no API or screen changes. If an end-to-end test finds a bug, I'll report it and propose the fix as its own change.
- **Regression risk:** low (tests and docs only). CI time will grow. I'll measure it, and run the end-to-end job only on pull requests if minutes are a concern.
- **Cost:** $0. The one risk is GitHub Actions minutes on a private repository; I'll measure and report before relying on it.
- **Rollback:** revert the pull request; nothing in production changes.
- **Excluded:** staging, live providers and Railway (Phase 10), and any new feature.

### Acceptance criteria

- All 2,507 existing tests still pass, plus the new end-to-end tests, in CI.
- Each end-to-end flow above passes against fresh seed data, at 390px and desktop width where it has a screen.
- The README's local-run steps work as written on a clean checkout.
- The accessibility audit and the performance check pass and are recorded.
- The provider readiness list and the launch blockers list are complete.
- One pull request into `main` lists what changed and the results. It isn't merged without Erica's approval.
