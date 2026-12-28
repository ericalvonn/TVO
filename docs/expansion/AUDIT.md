# Expansion audit and reuse matrix

Audited on 2026-12-28 against `main` at `6e113fc` (Phases 0–8, the pricing update and the runbook). This is the first assignment of the Phase 9+ brief: no application code, migrations or packages were added.

Status key: **Complete** (exists and meets the requirement), **Partial** (exists, needs finishing), **Extend** (a close fit exists; build on it), **New** (nothing fits; new tables or code, each justified), **Integrate** (an outside service does the core work behind an adapter), **Blocked** (code can be built now; going live needs an outside approval Erica must get).

## The base this builds on

| Area                     | What exists (tables · routes · screens)                                                                                                                                                                                                                                                                                                           |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Organizations and people | `organizations` (type nonprofit/business/studio, `branding`, `labels`, `settings`, `module_overrides`, `limit_overrides`), `users` (`platform_role` = studio_admin only), `memberships` (owner, manager, staff, volunteer, member), `support_sessions`, `audit_log`. 2FA for admins, owners and managers.                                         |
| CRM                      | `contacts` (person/org, `contact_type`, `is_minor`, guardian relationships), `contact_relationships`, `tags`, `custom_fields`, `saved_segments`, `pipelines` (case, sales, job) with `stages` and `items`, `activities` (internal/shared, sensitive), `files`, duplicates and merge.                                                              |
| Forms and requests       | `forms`, `form_fields`, `submissions`, `service_requests` (estimate, overage approval, written approval), `studio_time_entries` (allowance vs overage, now also prepaid hours).                                                                                                                                                                   |
| Scheduling and events    | `services`, `availability_rules`, `blackout_dates`, `calendar_connections` (Google, Microsoft), `appointments`, `events`, `registrations` (guardian attestation, pickup), `event_participants`.                                                                                                                                                   |
| Communication            | `consents` (email/sms, service/marketing), `email_suppressions`, `templates`, `campaigns` (studio approval), `message_threads`, `messages`, `sms_registrations`, `sms_messages` (cost per text).                                                                                                                                                  |
| Enablement               | `diagnostic_questions`, `leads`, `diagnostics`, `operating_profiles` (answers JSON), `roadmap_items` (AI or studio drafted, studio approved, guide/assist/handle), `tasks` (handled/decision/next_step; client/automation/studio), `knowledge_items`.                                                                                             |
| Proof Room               | `evidence_items` (verified flag, expiry, 4 automatic metrics), `evidence_links`, `applications` (grant/bid/other), `requirements`, `responses` (AI drafts grounded in vault items, human approval), `portfolios`, `portfolio_items`, PDF export, `credit_profiles` (DUNS, Paydex, Intelliscore, Equifax), `tradelines`.                           |
| Money                    | `plans`, `coupons`, `subscriptions` (copied price, term, coupon, annual rule), `billing_invoices` and lines, `payment_records`, `processor_accounts` (Stripe Connect Standard), client `invoices`, `donations`, `recurring_donations`, `payments`. Pricing update: `products`, `plan_products`, `organization_products`, `studio_internal_rates`. |
| Automation and reports   | `automation_recipes` (4 built-in recipes), `jobs` (background queue with dedupe), `report_snapshots` (monthly report), studio dashboard.                                                                                                                                                                                                          |
| Operations               | `system_heartbeats`, `system_events`, monitoring and alerts, restore drill, full export (`transfer.ts`, every client table), legal links, CSRF and least-data checks.                                                                                                                                                                             |
| Providers                | Email (Resend), storage (S3-compatible), payments (Stripe), texting (Twilio), calendars (Google, Microsoft), drafting (Claude: roadmap and Proof Room responses). Each has a stand-in that refuses to run in production.                                                                                                                          |
| Widgets                  | booking, diagnostic, donate, events, newsletter, request.                                                                                                                                                                                                                                                                                         |

80 application tables plus 6 auth tables, all with row security forced. 16 migrations.

## Capability audit

### 5.1 The Proof Room, complete (Signature): **Extend**

- **Exists:** Evidence (vault with verification, expiry warnings, auto metrics `cases_resolved`, `people_served`, `event_attendance`, `appointments_kept`), Opportunities in part (`applications` with funder, kind, due date, status, `requirements`, `responses`), drafting grounded only in vault items with human approval, portfolios, PDF export, credit tracker. Screens: `w/[slug]/proof`, `/vault`, `/applications/[id]`, `/portfolios/[id]`, `/credit`. Tests: phase 5 db/api suites.
- **Missing:**
  - Evidence: testimonials and references with the giver's consent; case studies; past performance as a kind.
  - Readiness: a readiness score with its calculation, funding checklists, missing documents, capability gaps.
  - Opportunities: source URL, verification status, eligibility comparison, owner, required documents.
  - Results: awards, deliverables, reporting schedules, outcomes, sponsorship fulfillment, impact reports.
  - Automatic flow into Evidence from projects, KPIs and programs (today only 4 metrics).
- **Approach:**
  - Extend `evidence_items.kind`, the auto-metric list, `applications` (source, eligibility, owner, verification) and `requirements`.
  - Results: an award becomes an `applications` status plus `obligations` rows. That's a **new table**: reporting schedules and deliverables recur and have due dates, owners and evidence, and nothing models recurring obligations.
  - The readiness score is a SQL function over existing data, with its parts returned. No stored score.
  - Testimonial consent reuses `consents`, extended with a purpose.
- **Risks:** eligibility language that sounds like a promise; drafted text inventing facts (existing grounding check must cover new kinds).

### 5.2 The Operating Profile fills everything (Signature): **Extend**

- **Exists:** `operating_profiles.answers` (JSON), onboarding screen, `applied_at` (the profile already switches modules and seeds the roadmap), and the roadmap drafter, which reads it.
- **Missing:** a field registry (which answer feeds which form field, grant question, website request or packet), "where this answer was used", and correcting in one place.
- **Approach:**
  - A `profile_fields` catalog maps a profile key to form fields and response questions, with a `source_key` column on `form_fields` and requirement and response questions.
  - A **new table** `profile_usages` (org, profile key, target type, target id, used at). It's needed because "show where each answer was used" is a record of past uses, which no table holds.
  - Prefill happens at render time, so a correction flows to future uses. Past submitted documents are never rewritten.
- **Risks:** prefilling a public form with private data. Only fields marked public can prefill public widgets.

### 5.3 Digital assistants DVA and DEA (Signature): **Extend + New (metering)**

- **Exists:**
  - The briefing (workspace home with decisions, including `approve_product`), guide/assist/handle modes on roadmap items and tasks, `knowledge_items`, messaging, the Claude drafters, and the approval flow.
  - DVA/DEA are products with allowances (`products.allowances`), plan inclusions (`plan_products`) and owner approval (pricing update).
- **Missing:**
  - Assistant features: email drafting and follow-ups, meeting summaries, document generation and analysis, transcription, weekly action plan, bottleneck analysis.
  - Metering of every operation, length limits, 75/90/100% alerts for digital usage, the usage meter, AI cost per organization, and "Escalate to Proof & Batter".
- **Approach:**
  - One assistant service in the API that calls Claude through a new `assistant` provider (same pattern as the drafters, with a test stand-in).
  - **New table** `usage_events`: org, category (one of the 6 allowance keys), quantity, status (pending/succeeded/failed), cost in micro-cents, model, request ref, idempotency key. Needed because there is no ledger of countable operations; `studio_time_entries` is human minutes.
  - Allowance = plan or product allowance + prepaid packages (`organization_products` kind usage_package) − succeeded events this cycle. Failed events never count. Each event has exactly one category (database check).
  - Escalate = a `service_requests` row (existing).
  - Transcription needs a speech-to-text provider. Claude doesn't transcribe audio; see RISKS_AND_INTEGRATIONS.
- **Risks:** AI cost against the $150/month ceiling; prompt injection from client documents; cross-organization leakage. Every call is built from one organization's rows under that user's RLS context.

### 5.3a Human assistants VA and EA: **Partial**

- **Exists (pricing update):**
  - Prepaid blocks of 5/10/20 hours, single hours after a block, owner approval, invoices.
  - Time logged through `log_product_time` against the block, kept apart from plan hours.
  - 75/90/100% emails, retainer overage only by approved request. Wages are studio-only.
- **Missing:**
  - "Handle it for me" from the briefing, tasks, emails and messages, and recurring requests.
  - A studio work queue with claim and a question thread.
  - A least-privilege assistant role. Today only `studio_admin` exists, and it sees every organization.
  - Approval before sending on the client's behalf.
- **Approach:**
  - Requests are `service_requests` with `organization_product_id` (exists), plus `recurrence` and `claimed_by` columns. The thread is a `message_threads` row linked to the request.
  - A new platform role `studio_assistant`. A **new table** `studio_assignments` (user, org, from, to) is needed because row security must know which organizations an assistant may see; RLS helpers gain an assignment check.
  - Sending for the client uses the existing campaign/message approval pattern.
- **Risks:** this is the largest security change in the expansion, because it adds a new kind of cross-organization user. It needs RLS matrix coverage for the new role on every table.

### 5.4 Brand Vault and creative approvals (Signature): **Extend + New**

- **Exists:** `files` (S3 storage, internal/shared visibility, signed download links), `organizations.branding` (logo, colors used by portal and widgets), approval patterns.
- **Missing:** asset categories (logo formats, fonts, guidelines, photos, templates), share links for printers and partners, proofs with rounds, comments and approve/request changes.
- **Approach:**
  - Add a `brand_category` column to `files`.
  - **New tables** `proofs` (subject, status, current round) and `proof_rounds` (file, round number, decision, decided by). They're needed because a version chain with a decision per round doesn't fit `files` or `activities`.
  - Comments are `activities` linked to the proof.
  - External share links are time-limited signed URLs (existing storage).
- **Risks:** public share links leaking; they must expire and be revocable.

### 5.5 Website Management Center (Signature): **New + Integrate**

- **Exists:** the `site_care` module flag; `sites/acts` (a Next.js build of the ACTS site); service requests and studio time for change requests; monitoring code for the platform itself.
- **Missing:** site inventory, domain/SSL dates, uptime, broken links, form health, deploy history, analytics, Search Console, SEO and accessibility history, hosting costs.
- **Approach:**
  - **New tables** `sites` (org, URL, host, authorized domains, renewal dates, cost) and `site_checks` (site, kind, result, measured at). They're needed because nothing models a client website.
  - Uptime via UptimeRobot or our own worker check. SSL expiry by a TLS handshake from the worker. Analytics and search through Google APIs (OAuth per client). Broken links and accessibility via a worker crawl of authorized domains only.
- **Conflict to resolve:** the brief says ACTS runs on WordPress on Hostinger, but the repository holds a Next.js ACTS site in `sites/acts`. Which one is live decides how ACTS is monitored and updated.

### 5.6 Projects, SOPs and documents: **Extend + Integrate**

- **Exists:** `items` in `pipelines` with stages, assignees, due dates, custom fields, files and activities; `tasks`; `knowledge_items` (studio-wide guides); `files`; approvals.
- **Missing:**
  - Projects: milestones, dependencies, board and timeline views, templates, workload.
  - SOPs: versions, review dates, acknowledgments, checklist runs.
  - Documents: templates, proposals, agreements, expirations, e-signature.
- **Approach:**
  - A project is an `items` row in a new pipeline kind `project`. Its tasks are `tasks` with a new `item_id`, plus `depends_on` and `kind 'milestone'`. Board = stages, timeline = due dates. No second task system.
  - SOPs: **new tables** `sops` (org, title, owner, review date, current version) and `sop_versions` (body, checklist steps, published by). They're needed because `knowledge_items` is studio-wide, has no org and no versions. Acknowledgments are `activities`. Running a checklist creates `tasks`.
  - Documents: **new tables** `documents` (org, template, contact/item link, status, expires on, signature request ref) and `document_templates`. Signing goes through an e-signature provider adapter.
- **Risks:** e-signature cost (see RISKS_AND_INTEGRATIONS); prohibited uploads (existing least-data check covers text, not file contents).

### 5.7 Goals, KPIs and compliance: **Extend + New**

- **Exists:** `report_snapshots` (monthly numbers), evidence auto metrics, roadmap, the Operating Profile (entity type, location).
- **Missing:** goals, objectives, KPI definitions with target vs actual, trends, board reports, and a compliance calendar with sources.
- **Approach:**
  - **New table** `kpis`: org, name, source (`auto:<metric>` or self-reported), target, period, goal. Values come from the same SQL metric functions as evidence, and self-reported values are labeled.
  - **New tables** `compliance_rules` (studio-maintained: requirement, applies to org type/industry/location, source URL, last checked) and `compliance_items` (org's instance, due date, status). They're needed because rules must carry a source and checked date.
  - Board reports reuse the monthly report and PDF code.
- **Risks:** compliance read as legal advice. The wording must say administrative help.

### 5.8 Merchandise and print production: **Extend**

- **Exists:** `items` in a `job` pipeline, client invoices and payments, files, service requests.
- **Missing:** product requests, proofs (from 5.4), supplier and fulfillment, cost and margin, shipping, repeat orders, campaign links.
- **Approach:**
  - An order is an `items` row in a `merch` pipeline, with custom fields for supplier, cost and tracking; proofs come from 5.4; invoicing uses existing client invoices.
  - Print on demand goes through a fulfillment adapter. Printful has no monthly fee and charges per order.
- **One-of-one test:** moderate. It ties the Batter Shop to the platform, but is mainly the studio's own order tracking. Recommend building it as configuration of existing pipelines, not new tables.

### 5.9 Nonprofit operations: **Extend + New**

- **Exists:** contacts (minors and guardians), events and registrations (youth, guardian attestation, medical notes), donations and recurring gifts with receipts, volunteer role, `contact_type`.
- **Missing:** volunteer applications, availability, assignments, hours and screening status; programs, cohorts, outcomes and surveys; memberships and renewals; board terms and minutes; resource directory; grant reporting.
- **Approach:**
  - Volunteers are contacts with `contact_type 'volunteer'`. Applications are forms. **New table** `volunteer_shifts` (assignment, hours, verified by), needed for hours.
  - Programs and cohorts: **new tables** `programs` and `program_enrollments` (contact, cohort, status, outcome); outputs feed evidence.
  - Members: products and invoices.
  - Board: contacts tagged board, with meetings as events and minutes as documents (5.6).
  - Grant reporting: 5.1 obligations.
- **Risks:** youth data. No new youth fields without approval. Screening stores status only.

### 5.10 Tool Savings view: **New (small)**

- **Exists:** nothing client-facing about replaced tools; plan data.
- **Approach:**
  - **New table** `replacement_tools`: category, tool name, plan tier priced, monthly price, source URL, checked on, estimate flag, plans it maps to. It's needed because prices must carry a source and date.
  - The client view totals the tools mapped to their plan, plus studio minutes used this month (existing ledger). No internal costs are shown.

### 5.11 Studio profitability and capacity: **Extend + New**

- **Exists:** studio dashboard (MRR, clients by plan, hours, at-risk clients), `studio_internal_rates` (wages and overhead), the studio-time ledger, texting cost per message, billing invoices.
- **Missing:** costs by category per org (hosting share, storage, email, AI, providers), allocation rules, contribution margin, utilization, staff capacity.
- **Approach:**
  - **New table** `cost_entries`: org or null, category, amount, kind (actual/allocated/estimate), period, source. It's needed because only texting cost is stored today.
  - Allocation rules are rows in `studio_internal_rates`. Contribution margin is a SQL view, labeled as such. Studio-only RLS.

### 5.12 Referrals and partners: **New (small)**

- **Exists:** coupons, contacts, campaigns, payments.
- **Approach:**
  - **New tables** `referral_partners` (contact, commission terms, approved by) and `referrals` (code, referred org or lead, status, reward, payout status, approved by). They're needed because attribution and payout status have no home.
  - Payouts are manual only. A refund reverses the commission. Duplicate detection reuses the contact matching.

### 5.13 Financial visibility: **Extend + Integrate**

- **Exists:** client invoices, payments, donations, Proof & Batter billing invoices, monthly report.
- **Missing:** budget vs actual, expense categories, cash flow, and QuickBooks Online.
- **Approach:**
  - An accounting adapter (QuickBooks Online) reads profit and loss, expenses and accounts into **new table** `finance_snapshots` (org, period, figures, source, fetched at). It's needed because QuickBooks is the system of record and we keep only dated read copies.
  - Budget targets live in `kpis` (5.7). No bank or account numbers are stored.

### 5.14 Build-your-own Launch package: **Extend**

- **Exists:** the whole catalog as data (plans, products, ranges, quotes, setup fees, terms), the request widget, leads, contacts.
- **Approach:**
  - A new `pricing` widget reads a public catalog endpoint (no wages, no floor). The "better value" rule compares the total with the next plan's price.
  - A submission creates a lead with the selections attached; proposals come from 5.6 documents. Quoted items show as "quoted".

### 5.15 Upgrade and add-on recommendations: **Extend**

- **Exists:** signals (product purchases, hours alerts, allowance events once 5.3 lands, plan modules), the owner decision list, product proposals with owner approval.
- **Approach:**
  - A worker job computes signals into briefing decisions, each with its reason and price difference. Accepting one creates a proposal through the existing `propose_product`/plan-change flow. No new table: signals are computed, and dismissals go in the org's `settings`.

### 5.16 Client offboarding: **Partial**

- **Exists:** cancellation with the early-cancellation balance (`app.cancellation_balance`), billing run ends cancelled plans, ending products, full export, calendar disconnect, recipe switches, support sessions.
- **Missing:** an approved offboarding checklist, read-only portal grace period, retention and deletion, website handover record, reactivation, revoking studio access.
- **Approach:**
  - **New table** `offboardings`: org, steps JSON with who and when, approved by, grace ends, delete after. It's needed for the auditable step log.
  - `organizations.status` gains `read_only` and `closed`. The RLS write helpers refuse writes when read-only.
  - Deletion is a worker job that keeps invoices and the audit log.
- **Risks:** deletion is irreversible. It needs Erica's approval, a backup check and a dry-run listing.

### 5.17 Branded portal domains: **New + Integrate**

- **Exists:** portal on one domain with `/[org]` paths, per-org branding, `TRUSTED_ORIGINS` for sign-in.
- **Constraint found:** Railway allows 20 custom domains per service on Pro and won't raise that much for multi-tenant use ([forum](https://station.railway.com/questions/custom-domain-limit-20-service-multi-b14ad23b), checked 2026-12-28). Cloudflare for SaaS includes 100 custom hostnames, then $0.10 each a month ([plans](https://developers.cloudflare.com/cloudflare-for-platforms/cloudflare-for-saas/plans/), checked 2026-12-28).
- **Approach:**
  - **New table** `org_domains`: org, hostname, status, verification records, verified at, last checked. The worker re-verifies.
  - The portal maps hostname → org slug only after verification. Every query still runs under that org's RLS context (hostname alone never grants access).
  - Auth trusted origins are read from verified domains. The sign-in cookie per domain needs a Better Auth review.
- **Risks:** host-header spoofing, cookie scope, email sending domains (Resend domain per org is a separate cost question).

### 5.18 Stripe Connect for client payments: **Partial**

- **Exists:** Connect Standard account creation, onboarding links, account status (`processor_accounts`, shown on the workspace Money page), payments on the connected account, webhooks for platform and Connect events, full refunds, recurring donations. Platform billing is kept separate.
- **Missing:**
  - Disputes (`charge.dispute.*` not handled) and partial refunds (only a full refund reopens an invoice or gift). Onboarding status is already shown on the workspace Money page.
  - A platform fee decision (none today), offboarding disconnect, and end-to-end tests in Stripe test mode on staging.
- **Approach:** finish in Phase 10 against Stripe test mode. No platform fee unless Erica approves one.

### 5.19 Advanced automation engine: **Extend + New**

- **Exists:** 4 built-in recipes with per-org switches and settings, a background job queue with dedupe, retries and failure tracking, and approval patterns.
- **Missing:** triggers/conditions/actions as data, studio templates, run history per automation, pause, safe retries, counting runs against allowances.
- **Approach:**
  - Generalize `automation_recipes` into templates (studio-owned definitions) and per-org enablement (existing table, plus `definition` JSON).
  - **New table** `automation_runs`: automation, trigger ref, status, steps, error, idempotency key. It's needed for run history and no-duplicate runs (`jobs` rows are deleted or reused and aren't per-automation history).
  - Each succeeded run writes one `usage_events` row (category workflows). Actions that send or charge create an approval decision instead of acting.
- **Risks:** runaway loops (a run that triggers itself): depth limit and dedupe.

### 5.20 Business credit reporting: **Blocked (outside approval)**

- **Exists:** credit tracker (`credit_profiles`, `tradelines`), Proof & Batter billing invoices with due and paid dates and days early or late (the data to report).
- **What's needed outside:**
  - **Equifax:** requires at least 500 trade-credit records from a furnisher that isn't a licensed lender ([Equifax](https://www.equifax.com/business/data-furnishers/commercial/), checked 2026-12-28). At under 25 clients, Proof & Batter can't furnish to Equifax directly.
  - **Experian:** business data reporting is free but needs membership approval and full-file reporting of all accounts ([Experian](https://www.experian.com/business/solutions/data-furnisher-reporting/commercial-data-furnish)).
  - **Dun & Bradstreet:** says trade sharing is free and open to non-customers, with D&B's right to refuse ([D&B](https://www.dnb.com/products/finance-credit-risk/global-trade-exchange-program.html)).
  - "Full-file" means every client's account is reported, not only those who opt in. That conflicts with the brief's opt-in rule unless the bureau allows reporting only consenting accounts. Erica must confirm this with each bureau.
- **Approach (build now, send stays off):**
  - A `bureau` provider interface with a file-only stand-in. A consent record per client (extend `consents` with a `credit_reporting` purpose, stored with the agreement).
  - **New tables** `bureau_batches` (bureau, period, status, file, approved by, sent at) and `bureau_disputes`. Validation, a review screen, and Erica's approval per batch.
  - The send step is switched off and shows "awaiting bureau approval".
- **Erica's steps:**
  1. Apply to D&B and Experian as a data contributor.
  2. Ask whether opt-in-only reporting is accepted.
  3. Have an attorney review the client consent wording.

## Requirements that already exist, partly exist, or are new

- **Mostly built:** Stripe Connect (5.18), human-assistant hours and billing (5.3a), offboarding money and export (5.16), the catalog for the package builder (5.14), Proof Room foundations (5.1).
- **Extend existing:** 5.1, 5.2, 5.3 (features), 5.4, 5.6, 5.7, 5.8, 5.9, 5.13, 5.14, 5.15, 5.19.
- **Genuinely new:** AI metering (5.3), Website Management Center (5.5), Tool Savings data (5.10), cost tracking (5.11), referrals (5.12), branded domains (5.17), bureau batches (5.20).

## Duplicates, conflicts and fit

- **One usage ledger.** 5.3 metering, 5.15 signals, 5.19 workflow counts and 5.11 AI cost all come from one `usage_events` table, not four.
- **One catalog.** 5.10, 5.14, 5.15 and billing read the same `plans`/`products` data. The website must not keep its own price list.
- **One metric source.** Evidence auto metrics (5.1), KPIs (5.7), monthly reports and board reports should share one set of SQL metric functions.
- **Two task-like systems already exist** (`items` and `tasks`). Projects (5.6) must not add a third. The plan above links tasks to items.
- **Grant reporting** appears in 5.1 (Results), 5.7 (reporting deadlines) and 5.9. It's one `obligations` table.
- **Section 1 is out of date:** `main` is already the default and protected, the runbook is merged (PR #3), the pricing update is merged (PR #4), there are 16 migrations, 80 application tables and 2,507 tests.
- **"Pricing doc":** section 4 refers to a pricing doc that isn't in the repository. The approved details live in `DECISIONS.md` (2026-12-27) and migration 0016.
- **Fit with "one of one":**
  - Strongest: 5.1, 5.2, 5.3, 5.4, 5.5, 5.10.
  - Weakest: 5.8 merchandise (studio order tracking more than client value; keep it as pipeline configuration) and 5.20 credit reporting (high compliance load, outside approvals, and Equifax closed at this scale). Recommend keeping 5.20 but planning D&B first.
  - 5.12 referrals is fine as specified (lightweight).
- **Launch timing:** making every phase a launch blocker means the platform doesn't launch until Phase 19 passes. That is many months of work (see the roadmap). Erica may want to reconsider, but the brief is followed as written.

## Proposed plan mapping

Modules are the existing `plans.modules` codes; new codes are in _italics_. Studio-only items are never shown to clients.

| Capability                              | Launch            | Foundation                  | Growth                                   | Managed                                                 | Partner  | Add-on              | Studio-only part   |
| --------------------------------------- | ----------------- | --------------------------- | ---------------------------------------- | ------------------------------------------------------- | -------- | ------------------- | ------------------ |
| 5.1 Proof Room evidence and readiness   | —                 | —                           | ✓ (`proof_room_vault`, `credit_tracker`) | ✓ advanced (`proof_room_portfolios`, `grant_responses`) | ✓        | —                   | verification queue |
| 5.1 Opportunities and Results           | —                 | —                           | ✓ basic                                  | ✓ funding and contract readiness                        | ✓        | —                   | —                  |
| 5.2 Operating Profile fill-everywhere   | ✓                 | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | field registry     |
| 5.3 DVA                                 | add-on            | ✓ included                  | (DEA)                                    | (DEA)                                                   | (DEA)    | $99/mo              | AI cost            |
| 5.3 DEA                                 | add-on            | +$100 upgrade               | ✓                                        | ✓                                                       | ✓ custom | $199/mo             | AI cost            |
| 5.3a VA/EA hours                        | add-on            | add-on                      | add-on                                   | add-on                                                  | add-on   | blocks              | work queue, wages  |
| 5.4 Brand Vault and proofing            | ✓ (assets)        | ✓                           | ✓                                        | ✓                                                       | ✓        | creative extras     | —                  |
| 5.5 Website Management Center           | ✓ health summary  | ✓                           | ✓ + analytics                            | ✓                                                       | ✓        | Site Care + Hosting | full center        |
| 5.6 Projects and tasks                  | —                 | ✓ (_`projects`_)            | ✓                                        | ✓                                                       | ✓        | —                   | templates          |
| 5.6 SOPs, documents and agreements      | —                 | —                           | ✓ (_`sops`_, _`documents`_)              | ✓                                                       | ✓        | tool add-on         | —                  |
| 5.7 KPIs                                | —                 | —                           | ✓ (_`kpis`_)                             | ✓                                                       | ✓        | —                   | —                  |
| 5.7 Compliance reminders                | —                 | —                           | —                                        | ✓ (_`compliance`_)                                      | ✓        | tool add-on         | rule library       |
| 5.8 Merchandise                         | —                 | —                           | —                                        | —                                                       | —        | per order           | all                |
| 5.9 Nonprofit tools                     | —                 | —                           | —                                        | ✓ (_`nonprofit_ops`_)                                   | ✓        | tool add-on         | —                  |
| 5.10 Tool Savings                       | ✓                 | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | price data         |
| 5.11 Profitability                      | —                 | —                           | —                                        | —                                                       | —        | —                   | all                |
| 5.12 Referrals                          | ✓ (refer others)  | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | payouts            |
| 5.13 Financial dashboard and QuickBooks | —                 | —                           | —                                        | ✓ (_`finance`_)                                         | ✓        | tool add-on         | —                  |
| 5.14 Package builder                    | public            | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | —                  |
| 5.15 Recommendations                    | ✓                 | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | studio signals     |
| 5.16 Offboarding                        | ✓                 | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | approval           |
| 5.17 Branded portal domain              | —                 | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | setup              |
| 5.18 Client payments                    | —                 | ✓ (`invoices`, `donations`) | ✓                                        | ✓                                                       | ✓        | —                   | —                  |
| 5.19 Automation engine                  | —                 | basic recipes               | ✓                                        | ✓ `managed_automations`                                 | ✓        | tool add-on         | template builder   |
| 5.20 Credit reporting                   | opt-in, all plans | ✓                           | ✓                                        | ✓                                                       | ✓        | —                   | batches            |

Questions for Erica, before Phase 11 changes any entitlement:

1. Section 4 lists "diagnostic, Operating Profile, startup roadmap" for Launch, but `roadmap_review` is in Growth's modules. Should Launch get the startup roadmap?
2. Section 4 lists "projects and tasks" for Foundation and "SOPs, documents, KPI tracking" for Growth. These need new module codes; the mapping above follows section 4.
3. Branded portal domains: which plans? Proposed Foundation and up, since Launch has no portal.

## Replacement-value analysis (outline for 5.10)

The full analysis is Phase 11 work: every price needs a source link and a checked date, and none may be invented.

1. **Categories, per plan:**
   - website builder and hosting, CRM, forms, scheduling, email marketing, client portal, invoicing and payments;
   - project management, e-signature, document management, KPI dashboard;
   - grant tracking, a business credit monitoring tool, uptime and SEO monitoring, a social graphics service;
   - an AI assistant, a virtual-assistant service, and an automation platform.
2. **For each category:**
   - one commonly used tool at the tier a small organization (5 users) would need;
   - its published monthly price, the source URL, and the date checked;
   - whether the price is per user (multiplied by 5) and whether it's an estimate.
3. **Per plan:** total the categories that plan replaces. Show the total next to the plan price, and show studio hours handled at the $125 rate as a separate line, labeled as studio time, not as a tool.
4. **Stored as `replacement_tools` data, re-checked quarterly.** Rows older than 120 days show "price last checked on …".
5. **Wording rule:** "tools you'd otherwise pay for", never "savings guaranteed".
