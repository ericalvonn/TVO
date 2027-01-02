# Decisions

Every decision made during the build, newest last. Each entry has a date, what was decided, and why.

## Phase 0 — Foundation

### 2026-12-20 — Approved plan

The Phase 0 plan was approved as proposed: Better Auth (self-hosted), passwordless sign-in for everyone, the four data-model additions (`plans` now, `support_sessions`, `users.platform_role`, the `auth` schema), and the dependency list.

### 2026-12-20 — This repository is the monorepo; ACTS moves to `sites/acts`

The existing ACTS website was moved with `git mv` so its history is kept. It stays an independent npm project (own `package-lock.json`) outside the pnpm workspace, because it deploys separately to Hostinger.
**Follow-up:** `sites/acts` uses a Next.js server redirect (`/youth`), which a static Hostinger site can't run. Fix when the sites are worked on.

### 2026-12-20 — Tooling

pnpm 10 workspaces + Turborepo; TypeScript pinned to 5.9 because typescript-eslint doesn't support TypeScript 7 yet. TypeScript runs with `tsx` (development and the API in production) rather than a compile step, to keep the build simple. Revisit if start-up time matters.

### 2026-12-20 — Sign-in: Better Auth for magic links and sessions; our own two-factor step-up

Better Auth's two-factor plugin only challenges password sign-ins, so it would never ask for a code after a magic link. Better Auth handles magic links (single use, 15 minutes, stored hashed), sessions, origin checks and sign-in rate limits. Two-factor is our own small implementation: RFC 6238 codes (tested against the RFC vectors), no added dependency. Secrets are encrypted with AES-256-GCM; recovery codes are stored hashed; codes can't be reused; five wrong codes lock for 15 minutes. A session is marked verified in `auth.sessions.mfa_verified_at`.

### 2026-12-20 — Two-factor applies to the person, not the screen

Anyone who is a studio admin, or an owner or manager in any organization, must pass two-factor before the API does anything else for that session. This is simpler and stricter than checking per action.

### 2026-12-20 — Sign-up is off; accounts come only from invitations

The magic-link form never creates accounts and gives the same reply whether or not an email has one, so it can't be used to find out who's a client. Disabled accounts get no link, and lose access to existing sessions at once (sessions are read from the database on every request, with no cookie cache).

### 2026-12-20 — Better Auth origin checks pinned on

Better Auth turns off its origin and CSRF checks when it detects a test runner. They're set on explicitly so tests exercise production behaviour.

### 2026-12-20 — Three database roles plus a definer role

`app_user` (API), `app_auth` (sign-in, the only role that can reach the `auth` schema), and `app_definer` (no login, can bypass RLS, owns the permission functions). Migrations run as the administrator connection Railway provides. `pnpm db:bootstrap` creates the roles and sets the two login passwords from environment variables on every deploy.

### 2026-12-20 — Permission rules live in the database

Memberships, support sessions and the audit log have no write grants for `app_user` at all. They change only through permission-checked functions (`app.invite_member`, `app.change_member_role`, `app.remove_member`, `app.start_support_session`, `app.end_support_session`, `app.write_audit`) that write their audit entry in the same transaction. The API's own checks are for clearer messages; the database is the wall.

### 2026-12-20 — Roles are never read from the request

The API sets only `app.user_id` and `app.org_id` per transaction. Policies look roles up in `memberships`. With no organization set, client records return nothing.

### 2026-12-20 — Standard policy for client-record tables

`app.enable_org_rls(table)` installs the standard rule: the row's organization must be the request's, and the user must work there (owner, manager, staff, volunteer) or hold active support access. Phase 1 tables call it, then add narrower rules where the permission table requires them (for example staff seeing assigned items only). Portal members are deliberately not covered by the standard rule; each portal-visible table gets its own member policy.

### 2026-12-20 — Studio admins see organization metadata without support access

Studio admins can always see organizations, plans, memberships and the audit log, which they need for platform administration. Client records (contacts, cases and so on, from Phase 1) need an active support session with a reason. Each session lasts 5 to 480 minutes (60 by default), and the org's owner can see that it happened.

### 2026-12-20 — Only studio admins edit an organization's record in Phase 0

Owners will edit their own profile details through the Operating Profile in Phase 1. Plan, modules and status stay studio-only.

### 2026-12-20 — Nobody grants platform roles through the API

A trigger blocks `app_user` and `app_auth` from changing `platform_role` or `email`. Studio admins are made by an operator with database access.

### 2026-12-20 — Last-owner protection

An organization can't lose its last owner by role change or removal. Membership changes lock the organization row so two owners can't demote each other at the same moment.

### 2026-12-20 — Audit log is append-only for everyone

A trigger blocks update, delete and truncate, including for the table owner.

### 2026-12-20 — Entitlements: plan modules plus per-org overrides

Effective modules = plan modules, plus overrides set to on, minus overrides set to off. The module list is code; which plan includes which module is data in `plans`.

### 2026-12-20 — Placeholder plan values (need confirmation)

The build document doesn't give these, so these values are placeholders, editable as data:

- Email campaigns per month: Growth 4, Managed 8, Partner 12 (the document says "more").
- **Events** is included from Foundation up. The document lists it only as a Phase 2 module, not under a plan.
- **Invoices, donations and texting** aren't in any plan yet; they're switched on per organization by override until Phase 6 pricing settles them.

### 2026-12-20 — Brand tokens are validated for contrast

Organization brand colours are checked before saving: 4.5:1 for text and links on the page and on cards, 3:1 for the accent, and 4.5:1 for button text on the accent. The check rejected two seed brands, so they were adjusted (Bayou Youth accent `#FCA311` → `#B45309`, Crumb & Copper accent `#B5651D` → `#9C5418`).

### 2026-12-20 — Base styles are framework-free CSS

`packages/ui` ships tokens, a contrast checker, brand validation and a plain CSS file, so the dashboard, the portal and the future website widgets (which may not use React) share one look. React components live in each app for now.

### 2026-12-20 — Same-origin API through Next.js rewrites

The dashboard and portal forward `/api/*` to the API service, so sign-in cookies are first-party on each host, including client portal subdomains later. Magic links are sent back to the origin that asked for them, if that origin is trusted.

### 2026-12-20 — Providers: interfaces and fakes only

Email, SMS, payments, storage and calendar each have an interface, a fake adapter and a contract test. Storage keys must start with `orgs/<orgId>/`, and URLs are signed and expiring. In production the API refuses to start with a fake email provider. Real providers will be chosen later.

### 2026-12-20 — Migrations are plain SQL with checksums

A small runner applies `packages/db/migrations/*.sql` in order, one transaction each, under an advisory lock, and refuses to run if an applied file has changed. Migrations 0001–0004 were edited during Phase 0 before any deploy; from the first deploy on, changes go in new files only.

## Phase 1 — CRM, requests and portal

### 2026-12-20 — Approved data-model additions

Approved before building: a `saved_segments` table (saved contact lists), `organizations.launched_at` (anchors the monthly studio allowance), `contacts.assigned_to` (staff and volunteers see only what's assigned to them), and consent wording plus timestamp stored on each form submission until Phase 3 adds a consents table, at which point existing records are copied over.

### 2026-12-20 — Public forms never create portal accounts

Requesters get a confirmation email with a reference number only. A staff owner or manager invites someone to the portal from their contact record. Minors and contacts without an email can't be invited. **Why:** chosen by the client; it keeps the portal to people the organization has actually checked.

### 2026-12-20 — Phase 1 tables have their own row-level policies

The Phase 0 helper `enable_org_rls` gives every org member the same access, which doesn't fit Phase 1's roles. Each Phase 1 table has narrower policies: owners and managers (and the studio under support access) manage everything; staff read and edit only what's assigned to them; volunteers read their assigned cases and add team-only notes; members read only their own records (or their dependents', through a guardian relationship), and only shared, non-sensitive updates and files. Columns that only functions or triggers may set (portal access, merges, case numbers, approval fields) are closed to the API by column grants. Every rule has a database test.

### 2026-12-20 — Sensitive notes can never be shared

A database check forbids a sensitive activity from being shared. Viewing a record with sensitive notes is written to the audit log (`contact.sensitive_viewed`, `item.sensitive_viewed`). Notes default to team only.

### 2026-12-20 — Least data, enforced twice

Form and custom-field labels that ask for Social Security, bank routing or card numbers are refused by a database check. Free-text answers and CSV imports are checked in the API for SSN-shaped numbers and card numbers (Luhn check), and the person is told why. "Account number" alone is allowed, so utility account numbers still work.

### 2026-12-20 — Forms are built by the studio, under support access

Only a studio admin with an open support session can create or change a form. Client owners see their forms and responses but don't edit them. **Why:** the spec makes the studio responsible for client sites; this keeps form wording, consent text and least-data rules under review.

### 2026-12-20 — Public form submissions

Accepted only from the organization's listed website origins (CORS) plus our own apps; a hidden honeypot field drops bots silently; 10 submissions per hour per visitor per organization (keyed on a hash of the IP, not the IP itself). A submission links to an existing contact by portal account or email but never overwrites their details.

### 2026-12-20 — Status emails say the status only

Until Phase 3 brings message templates, moving a case to a stage marked "email them" sends a short email with the portal label of the new status and, if they have portal access, a link. It never includes notes or anything the person wrote. No email goes to minors.

### 2026-12-20 — Studio allowance

Monthly periods are anchored to the launch date in the organization's time zone; unused time doesn't roll over. Work before launch is logged as onboarding and doesn't count. A request whose estimate fits the remaining allowance is approved automatically; otherwise the client must approve the extra time in writing, by typing their name, against stored wording that names the minutes, rate and maximum cost. The rate comes from the plan's `overage_cents_per_hour` limit, default $100 an hour. Time entries are never deleted; a studio admin can void one with a reason.

### 2026-12-20 — Files go through the API; local-disk storage for development

The API receives the upload (up to 10 MB; PDF, images, text, CSV), records it under row-level security, then stores it, so a file's permissions are checked before the bytes are kept. Downloads use five-minute signed links. A local-disk adapter serves development and tests; production refuses both the memory and local-disk adapters until a real storage provider is chosen.

### 2026-12-20 — CSV, zip and widget built in-house

The CSV reader/writer and the zip writer are small modules in the API rather than new dependencies (exports guard against spreadsheet formula injection). The request widget is an internal package, `@pb/widgets`: plain TypeScript compiled to one file, rendered inside a Shadow DOM so the client's site styles can't break it, and served by the API at `/widgets/request.js`.

### 2026-12-20 — Imports and exports

Owners and managers import contacts and cases from CSV, with a dry run first; people already on file (same email) are skipped, never overwritten, and problem rows are listed. The full export (JSON, a CSV per table, and every file, as a zip) is limited to the owner, or the studio under support access, and is audited. **Why:** it contains everything, including sensitive notes.

### 2026-12-20 — Every next step offers Guide me / Assist me / Handle it for me

On the briefing, "Guide me" explains the step in place, "Assist me" opens the page where it's done, and "Handle it for me" sends it to the studio as a work request, which is then scoped against the allowance like any other.

### 2026-12-20 — Cases board uses a "Move to" menu, not drag and drop

Each card has a labeled stage menu, so moving a case works by keyboard and screen reader and on a phone.

### 2026-12-20 — The API survives dropped database connections

A Postgres restart closed idle pooled connections, and the API crashed on the unhandled error. Pools now log the error and reconnect on the next query, with a regression test. Found during the Phase 1 browser walkthrough.

## Phase 2 — Booking and events

### 2026-12-20 — Approved plan and data-model additions

Approved before building: `event_participants` (one row per child under a guardian's registration), `calendar_busy_blocks` (busy times cached from synced calendars), `jobs` (background queue for reminders and calendar sync) and `service_staff` (who offers each service), alongside the tables the build document lists.

### 2026-12-20 — Calendar sync: build now, connect real accounts later

Google and Microsoft adapters are built behind `CalendarProvider` and tested against recorded API responses. "Bookings land on a connected calendar" is shown with a test calendar provider until the client creates a Google Cloud OAuth client and a Microsoft Entra app registration. **Why:** chosen by the client; this cloud session can't reach Microsoft's servers and no app registrations exist yet.

### 2026-12-20 — Background jobs: an in-house Postgres queue

A `jobs` table, claimed with `FOR UPDATE SKIP LOCKED` by a worker that runs inside the API service. **Why:** chosen by the client; no new dependency, and jobs run under the same database rules as everything else.

### 2026-12-20 — No double booking, enforced by the database

Appointments carry the time they block (including breaks and travel), and a Postgres exclusion constraint (`btree_gist` extension) refuses two booked appointments for the same person that overlap. Two people racing for the last slot: one gets it, the other is told to pick another time. **Why:** an application check alone can't stop a race between two requests.

### 2026-12-20 — Calendar tokens and change-or-cancel links are encrypted by the API

Calendar access tokens are encrypted with the existing AES-256-GCM keys, tied to the org and person. Change-or-cancel links carry a random token; the database keeps only its SHA-256 hash (to look it up) and the encrypted token (so reminder emails can repeat the link). Seeded demo bookings have no stored token, so their emails link to the portal instead. **Why:** a database leak alone doesn't give access to anyone's calendar or booking.

### 2026-12-20 — Change-or-cancel tokens ride in the URL fragment

Links look like `/{org}/manage/appointment#token=…`. The browser never sends the fragment to a server, so tokens stay out of server and proxy logs.

### 2026-12-20 — Calendar sync reads busy times; it doesn't import events

Every 15 minutes (and right after connecting) the worker asks the calendar for busy times over the booking window and stores times only, no titles. Busy times that exactly match an appointment we put on the calendar are ignored so a booking doesn't block itself. Bookings are pushed to the calendar as events without inviting the client as an attendee (least data, and no surprise invitations from Google or Microsoft). A `sync_cursor` column is reserved for incremental sync later. If a calendar refuses its tokens, the connection is marked for reconnecting instead of retrying forever.

### 2026-12-20 — The worker flag guards against mistakes, not attackers

Job functions (`claim_jobs`, `job_appointment` and others) refuse to run unless the transaction set `app.job_worker`. This stops request handlers calling them by mistake. It isn't a security boundary: the API role could set the flag, so every job function still only returns what the job needs.

### 2026-12-20 — Families wait together

When a guardian registers several children and there aren't enough spots for all of them, the whole registration goes on the waitlist, and moves up together when enough spots open (first come, first served). **Why:** families rarely want one sibling at camp and the other at home.

### 2026-12-20 — Event fees are shown, not yet collected

A priced event marks registrations "fee due" and tells the family the amount. Taking payment waits for Phase 6. Adult and all-ages events register the person filling in the form; only youth events register children, and only by a guardian.

### 2026-12-20 — Smaller additions to the data model

New contact sources `booking` and `event`; staff can now see contacts they have appointments with (`assignee_sees_contact` extended); reminder times are set per organization (`settings.booking.reminder_minutes`, default 24 hours and 2 hours before, up to four, audited); and errors for a missing required field now return `{ error, field, message }` so forms can point at the field.

### 2026-12-20 — The test calendar connects without a sign-in screen

The built-in test calendar skips the provider's consent screen and returns straight to the callback, so the whole connect flow can be shown and tested without Google or Microsoft accounts. It's refused in production.

### 2026-12-20 — Portal booking and event pages host the same widgets

`/{org}/book` and `/{org}/events` load the same booking and events widgets clients embed on their own sites (through the portal's own origin). Proof & Batter's free consultation is `/proof-and-batter/book`. **Why:** one booking flow to build, test and keep accessible.

### 2026-12-20 — Fix: the workspace event list (migration 0007)

The first version of the event list called an internal function the API isn't allowed to run, so it failed for everyone; no test covered it. Rather than open that function up (it would let anyone read another organization's event by id), migration `0007` adds `app.workspace_events()`, which returns only the current organization's events and only to people who work there. Tests now cover the list for volunteers, staff and managers, and refuse it to members and other organizations. All functions the API calls were rechecked against what it's allowed to run.

### 2026-12-20 — Known gaps left for later phases

An event with the slug `new` can't be opened in the dashboard (that path creates events); slugs are made from titles, so this is unlikely. Widgets use the client's brand colors but fall back to system fonts unless the host site loads its brand fonts. Payment collection waits for Phase 6. Real Google and Microsoft connections wait for the client's app registrations.

## Phase 3 — Communication

### 2026-12-21 — Approved plan and choices

- **Email provider: Resend.** Chosen by the client. Called over its HTTP API with `fetch`, no SDK, so no new dependency. Built and tested against recorded responses now; connected when the client creates a Resend account and verifies a sending domain.
- **Data model additions approved:** `email_suppressions` (addresses that hard-bounced or complained, per organization, never sent to again) and `email_events` (delivery, bounce and complaint webhooks behind each send's result), alongside the document's `message_threads`, `messages`, `campaigns`, `campaign_sends`, `templates` and `consents`.
- **Newsletter signups are confirmed by email** (double opt-in): consent starts when they click the link.
- **Email replies come back into the contact's thread** through Resend's inbound webhook. Each thread has a private reply address; Resend's webhook carries only metadata, so the reply text is fetched with Resend's receiving API.

### 2026-12-21 — Consent is a log, by channel and purpose

`consents` is append-only: each row records granted, revoked or pending for one contact, one channel (email or SMS) and one purpose (`service` for messages about something the person booked or asked for, `marketing` for campaigns and newsletters), with the exact wording they saw, where it came from and who recorded it. The current state is the latest row. Consent checkboxes on forms now say which purpose they cover (`form_fields.consent_purpose`, default `service`), and form, booking and event consents are copied into the log as they arrive. Existing consent answers were backfilled. Guardians can't grant marketing consent for minors; children are never emailed directly. The older `consent` field on contacts stays in the API for compatibility but the log is the record.

### 2026-12-21 — Campaigns need the owner's approval, and any change sends them back

Managers write and submit campaigns; only the owner approves (the spec's "sensitive actions need human approval"). Editing a campaign that's waiting or scheduled puts it back to draft. Approval is refused without a mailing address in the sender settings (required in marketing email by CAN-SPAM). The plan's monthly campaign limit is checked at approval and again when sending starts; if the plan changed in between, the campaign returns to draft with a note.

### 2026-12-21 — Who a campaign reaches

Only contacts whose latest email-marketing consent is granted, who have an email address, aren't minors and aren't suppressed. Each skipped person is recorded with the reason (no consent, suppressed, no email, duplicate address), so results explain the gap.

### 2026-12-21 — Unsubscribing

Every campaign email carries a link to an unsubscribe page in the portal and RFC 8058 one-click headers, so mail apps can unsubscribe without a visit. The token is random, generated in the database and stored only as a hash. Unsubscribing revokes marketing consent; service messages still go. Members can also switch marketing email on and off in the portal.

### 2026-12-21 — Bounces and complaints

A hard bounce or a spam complaint adds the address to `email_suppressions`; a complaint also revokes marketing consent. Soft bounces don't suppress. Managers can lift a bounce (audited) once someone gives a working address; complaints can't be lifted.

### 2026-12-21 — Sending details

- Mail is sent from the platform's verified address with the organization's name: `"Org Name" <EMAIL_FROM address>`. Replies go to the organization's reply-to address, or, for one-to-one messages when `REPLY_DOMAIN` is set, to `reply+<key>@REPLY_DOMAIN`, where the key is random per thread and stored.
- One background job sends a whole campaign in batches of 50, with Resend idempotency keys so a retry never sends twice, and `EMAIL_SEND_INTERVAL_MS` to stay under Resend's rate limit (about 550 ms for the default 2 requests a second).
- Inbound replies are matched by reply address only; we record whether the sender's address matches the contact's (`sender_verified`) and strip quoted text from the reply.
- Webhooks are verified with the Svix signature scheme Resend uses, within a five-minute window, and each event is processed once.

### 2026-12-21 — Messaging is for staff who work with the person

Owners and managers can message anyone; staff can message contacts assigned to them or whose work is assigned to them. Volunteers have no messaging. Members see and write their own thread in the portal (30 messages an hour). Messages to minors are refused; staff write to the guardian.

### 2026-12-21 — Newsletter signups

The newsletter widget creates the contact (source `newsletter`) at signup with a pending consent, and sends a confirmation link good for seven days. It answers "check your email" whatever happened, so it can't be used to learn who's on the list, and it won't email anyone who previously reported spam. Like the other widgets it only runs on the organization's allowed sites, uses a hidden honeypot field and is rate limited.

### 2026-12-21 — Fixes found in the walkthrough

The briefing labelled the campaign approval button "Choose who handles it"; it now says "Read it and decide". The campaign editor kept its form in step with saved data by remounting, which lost the preview after an automatic save; it now updates in place.

### 2026-12-21 — Known gaps left for later phases

SMS consent is recorded but no SMS is sent until an SMS provider is chosen. Opens and clicks are recorded only once Resend tracking is switched on for the domain. Campaign email is built from simple blocks (heading, paragraph, button, divider); images wait for the storage provider decision. A real Resend account, a verified sending domain and an inbound domain are needed before going live.

## Phase 4 — Diagnostic and roadmap

### 2026-12-21 — Approved plan and choices

- **Data model additions approved:** `diagnostic_questions` (the questions are data, so the studio can change wording without a deploy; each diagnostic keeps the question version it answered), `diagnostics`, `leads` (studio-only: name, email, business name and consent from the public diagnostic, kept until the studio converts or closes them), `roadmap_items`, `tasks` and `knowledge_items`, as the document describes.
- **Roadmap drafts are written by Claude** and reviewed by the studio before the client sees anything. Chosen by the client over a rules library. Drafts use the Anthropic SDK (`@anthropic-ai/sdk`, dependency approved) with the latest Claude model by default (`ROADMAP_MODEL` changes it) and refusal fallback on. Only the diagnostic answers and scores, the Operating Profile, and activity counts are sent; never contact names, notes or files. Until an API key is set, a built-in test drafter stands in, as the console and memory email providers did in earlier phases.
- **Leads become organizations when the studio converts them:** the studio picks the plan and the lead is invited as owner. Sign-up stays off.
- **Questions and guidance are drafted by the build** in plain language with nonprofit variants, for the studio's review, and can be changed later as data.

### 2026-12-21 — Questions and guidance, for the studio's review

The build wrote 12 questions (strategy 3, brand 2, systems 3, marketing 2, proof 2), each with four answers scored 0 to 3 from weakest to strongest and a nonprofit wording, plus 12 short guides for Guide me. They're in `packages/db/src/seed-phase4-content.ts` and editable in the studio. Changing a question's wording, answers, area or barrier bumps its version; past diagnostics keep a snapshot of what was asked.

### 2026-12-21 — The roadmap is not behind a plan module

Every organization gets its roadmap and the in-app diagnostic. The existing `roadmap_review` module is the Growth plan's quarterly review _service_ (studio time), not the feature, so it doesn't gate this.

### 2026-12-21 — How drafting stays grounded and safe

- Only the diagnostic answers and scores, Operating Profile answers and activity counts are sent. No names, emails, notes or files. The client's own free-text answers are marked as their words, so instructions in them are ignored.
- Every drafted step must cite facts we sent, may link only to guides and pages we offered, and is dropped if it repeats an existing step. At most eight steps a draft.
- Drafts never include legal, tax or accounting advice.
- Refusal fallback is on: if the model declines, the server retries with a fallback model. If that also declines, the draft is skipped and the studio writes the steps by hand.
- Drafts are capped at `ROADMAP_DAILY_LIMIT` a day (default 50). Public submissions are rate limited per IP and to five a day per email address.
- Redrafting replaces machine drafts that haven't been approved; steps the studio wrote stay.
- api.anthropic.com can't be reached from the build environment, so the Claude drafter is tested with a stubbed response, and the walkthrough used the test drafter.

### 2026-12-21 — Assist me opens existing pages

Assist me links only to pages that exist and that the organization's modules allow: contacts, items, onboarding (for the Operating Profile), diagnostic, people, settings, booking, events, campaigns and inbox. A step with no fitting page offers only Guide me and Handle it for me. Handle it for me creates a studio work request; when the studio finishes or declines it, the step follows.

### 2026-12-21 — Test fix: sign-in rate limits between test files

The auth library keeps its per-IP rate limits in the database, and test files reused the same fake IPs, so tests failed depending on order. The API test harness now clears `auth.rate_limits` when it starts.

## Phase 5 — The Proof Room

### 2026-12-21 — Approved plan and choices

- **Data model approved:** `evidence_items`, `evidence_links`, `portfolios`, `portfolio_items`, `requirements`, `responses`, `credit_profiles` and `tradelines`, as the document describes, plus three additions: a free-text `program` label on evidence (there is no programs table), an `applications` table so one grant's or bid's checklist and questions stay together, and a stored counting rule on auto-figures so each one can show how it was counted. `credit_reports_sent` waits for bureau reporting, which stays off until about 20 paying clients.
- **Assist me drafts answers with Claude**, from the organization's own vault only, as the roadmap does. Every claim must cite a vault item; drafts citing anything else are rejected before anyone sees them. An owner or manager approves each answer before it leaves draft. A test drafter stands in until an API key is set.
- **PDF export uses `pdfkit`** (dependency approved), a pure-JavaScript library that runs in the API without a browser and embeds the brand fonts.
- **Plan gating:** Growth (`proof_room_vault`, `credit_tracker`) gets the vault, credit tracker, requirements and the response builder's Guide me and Assist me. Managed adds portfolios with PDF export (`proof_room_portfolios`), and Handle it for me on responses (`grant_responses`), which counts against one included response a quarter.

### 2026-12-21 — Decisions made while building

- **Studio staff reach the Proof Room through support access**, like every other workspace screen, though the database would also let a studio admin in through the org context. One rule for all screens is easier to audit.
- **Only owners and managers approve answers.** Studio staff can write and edit drafts with support access, but approval stays with the organization, because the answers go out under its name.
- **Drafts are checked before anyone sees them.** Beyond requiring a cited vault item, a sentence with a number (two or more digits) that none of its cited items contain is dropped, and the draft note says how many were left out. This catches invented figures without a second model call.
- **What the model sees:** the question, the application's title, funder and kind, the organization's name and type, and the vault's current (unarchived, unexpired) items. No contacts, cases or files.
- **Counted figures are recounted daily** by the worker, and on demand. A figure someone typed over keeps their number; "Use our count again" puts the count back. A counted figure with a hand-edited value shows the person's source, not the counting sentence.
- **Card and account numbers are refused** (13 or more digits in a row) in evidence titles, details and sources, credit notes and tradeline notes, in the database and the API.
- **Expiry reminders go out once per stage** (30 days before, and on expiry) to owners and managers, only while the vault module is on. Changing the expiry date resets them.
- **Handle it for me works per application, not per question.** It creates one studio request for all of the application's answers; the first one each calendar quarter is marked as included.
- **An approved answer returns to draft when its text, sources, question or word limit change**, so what is approved is always what was reviewed.
- **Edits only change the fields that were sent.** zod's `.partial()` still applies defaults, which would have cleared fields on edit; Proof Room edits use a helper that removes defaults.
- **The Proof Room joins the briefing:** documents expiring within 30 days, and applications with drafted answers waiting for an owner or manager.
- **Fonts for PDFs** (Fraunces, Manrope) are bundled in `apps/api/assets/fonts` with their Open Font License files.

## Phase 6 — Money

### 2026-12-21 — Approved plan and choices

- **Stripe is the first payment processor**, through the official `stripe` package (dependency approved), behind the existing `PaymentsProvider` interface. Payment pages are hosted by Stripe, so card numbers never touch our systems. Tests and development use the in-memory provider, because the sandbox can't reach Stripe.
- **Client money goes straight to the client's own processor account** (Stripe Connect Standard). Proof & Batter never holds or pays out client money; it only creates hosted payment pages on the client's account and records what the processor reports.
- **Proof & Batter bills organizations from its own ledger.** Subscriptions, founding rates, coupons, terms and cancellation balances live in our database; the worker issues each month's invoice with a hosted pay link (autopay later). Every one of those invoices gets a `payment_records` row (due, paid, days early or late) for future credit reporting.
- **Data model approved**, beyond the document's tables: `billing_invoices` and `billing_invoice_lines` (Proof & Batter's invoices to organizations), `coupons` as data, and `processor_accounts` (each organization's connected account and its status). Estimates and deposits are kinds of client invoice. Annual billing (pay 10 months, get 12) and extra users at $10 a month are subscription fields.

### 2026-12-22 — Decisions made while building

- **Foundation includes invoices and donations.** The document puts invoices, estimates and donations under Money without tying them to a plan; every plan from Foundation up can bill its customers or take gifts, since the money goes to the client's own account. Donations also require a nonprofit.
- **A coupon stacks on a founding rate**: the nonprofit 10% comes off whatever monthly price applies that month. Northside's founding $597 becomes $537.30.
- **Annual billing is offered only on the 12-month term**, where "pay 10 months, get 12" lines up with the term.
- **The plan follows the subscription.** Once an organization has a live subscription, the studio's old plan picker is locked (the API answers 409) and plan changes go through Billing, so modules and invoices can't disagree. Organizations without a subscription keep the plain picker.
- **Customers get a signed link, not a checkout link, by email.** Processor checkout pages expire within a day; the signed link (invoice id plus an HMAC) opens a page that always shows the current state and makes a fresh checkout when they choose to pay. It never shows drafts or the customer's email.
- **Giving an email for a receipt records a service consent** (source "donation"), so receipts and gift records follow the consent rule without signing anyone up for news.
- **Receipts and billing emails are jobs**, enqueued in the same transaction as the payment they confirm, so a crash can't record a payment without its receipt. Minors are never emailed.
- **Refunds are recorded only when full**, from the processor's event. Partial refunds stay with the processor's dashboard for now.
- **The worker flag is checked NULL-safely.** In a fresh database session `current_setting('app.job_worker', true)` is NULL, and `NOT (x OR NULL)` let a manager see a price. Every check now uses `IS NOT DISTINCT FROM 'on'`; a regression test covers it.
- **A development-only test checkout page** (`/api/dev/pay/:id`) stands in for Stripe's hosted page with the in-memory processor. It goes through the same handler as the webhook and, for monthly gifts, sends the first month's charge as Stripe does. It isn't registered in production or with Stripe.
- **Studio staff connect a payment account only with support access**, matching the database rule; owners do it themselves.
- **Seed billing is backdated** so each seeded organization has a realistic record: Northside two paid invoices and one past due, Crumb & Copper one paid and one open, a sent estimate, and gifts with receipts.
- **Deviation: no offline payments on client invoices yet.** Invoices are paid online through the processor; a check or cash payment against an invoice can't be recorded yet (gifts can). Studio admins can mark a Proof & Batter invoice paid with a note.
- **Money items join the briefing:** online payments recorded this week, client invoices past due, and the owner's open Proof & Batter invoice.
- **Test fix outside the phase:** a Phase 2 open-times test counted days from the server's UTC date while the seed counts from the organization's local date, so it failed in the evening in Houston. It now uses the local date.

## Phase 7 — Texting, automations and reporting

### 2026-12-22 — Approved plan and choices

- **Twilio is the texting provider, without its SDK**: REST calls with fetch, webhook signatures checked with Node's crypto (HMAC-SHA1 of the full URL and sorted parameters, compared in constant time). Each organization gets its own Messaging Service and number under the studio's account, so no per-client secrets are stored.
- **The studio tracks carrier registration** (brand and campaign: not started, submitted, approved, rejected) in `sms_registrations`. Texting stays off until both are approved and a sending number is set. Owners see the stage on their Texting page, the setup checklist and the briefing.
- **Foundation and up get texting**, billed at cost plus 20%: the provider's price is stored per text and billed monthly.
- **Data model approved**: `sms_registrations`, `sms_messages`, `automation_recipes`, `report_snapshots`. Text consent reuses `consents` (channel sms); `messages.channel` gains `sms`; templates gain an sms channel for saved texts.

### 2026-12-22 — Decisions made while building

- **Keyword replies: Twilio answers STOP, START and HELP itself on long codes**, and its default replies can't be switched off; Advanced Opt-Out customizes them (https://www.twilio.com/docs/messaging/tutorials/advanced-opt-out, https://support.twilio.com/hc/en-us/articles/223134027-Twilio-Support-for-Opt-Out-Keywords-SMS-STOP-Filtering). The app records every keyword's effect on consent, and sends its own reply only when the provider doesn't answer keywords (the in-memory provider).
- **STOP applies to the number, not one contact.** It revokes text consent for every contact in the organization with that phone or consent address, and skips texts already queued to it. START grants service texts again; marketing texts need a fresh yes.
- **Texts go only to the number the person agreed at** (the consent's address), not whatever phone is on the contact now.
- **Quiet hours are 9 PM to 8 AM in the organization's time zone** unless the studio changes them. Texts written in quiet hours wait. A reminder that would arrive later than 15 minutes before the appointment is skipped and logged, not sent late.
- **Every text is checked again just before it's sent**: registration, consent, quiet hours and expiry. A text queued before a STOP never goes out.
- **Texting usage is a separate invoice kind ("usage")**, issued in the monthly billing run for last month's priced texts, only once the total reaches $1; smaller amounts carry over. Prices are asked of Twilio two minutes after sending and for up to 35 days.
- **`messages.automation`** records which recipe sent an email, so owners see how often each ran and the "already asked" checks work.
- **Recipe modules.** Inquiry follow-up and the feedback request need the Managed plan's managed automations; appointment reminders by text need reminders; registration confirmation needs events. The studio can set a recipe up before the plan includes it; it runs once the plan does. Recipes skip minors, people without email, people who didn't agree to email, inquiries already answered, and anyone asked for feedback in the last 7 days.
- **The registration confirmation email always goes.** The recipe adds the organization's note to it and controls the text.
- **The booking widget's "Text me reminders" box** shows the server's exact wording. After booking, the widget sends the phone with the booking's manage token, which works for 30 minutes; the consent stores the wording, the source and the number. Minors are never texted.
- **A monthly report's numbers are fixed when it's built; its sentences are written when it's read**, so wording can improve without changing what a month said. Reports hold counts only, never names, notes or message text.
- **Studio dashboard churn signals**: a past-due invoice or a cancellation makes a client "at risk"; no activity in 30 days, a term ending within 60 days or studio time over the plan makes it "watch".
- **Production without a texting provider refuses to send** (each text fails and is logged) rather than using the in-memory provider or dropping texts silently.
- **Seed:** Magnolia's registration is approved (number (713) 555-0100), Bayou's brand is submitted, and Chris and Dana have agreed to texts with last month's reminders priced. The seeded reports for Northside and Crumb & Copper are mostly zeros, because the seed's records are dated today.
- **Deviation: the general automation engine stays post-launch**, as the document says; only the four built-in recipes exist.
- **Test fix:** API tests that change shared seed data (a plan, form rate limits) now put it back, because test files share one database and their order varies.

## Phase 8 — Launch readiness

### 2026-12-22 — Approved plan and choices

- **File storage is any S3-compatible bucket, without an SDK** (Cloudflare R2, AWS S3, Backblaze B2): requests are signed with AWS Signature Version 4 using Node's crypto, checked against AWS's published examples. Uploads go straight from the browser with a presigned PUT; downloads are presigned GETs of at most an hour.
- **Monitoring is built in, plus an outside uptime checker**, with no new dependency: a readiness check (database, worker, stuck jobs), a studio System health page, and alert emails to studio admins.
- **Accessibility: `@axe-core/playwright` as a development dependency only**, run by `scripts/a11y-audit.cjs` at 390px and desktop, with a manual keyboard and screen-reader pass.
- **Legal pages: links, plus an outline for the attorney.** `PRIVACY_URL` and `TERMS_URL` are linked from every footer, sign-in screen, the portal and every widget, and launch is blocked (a daily alert in production) until both are set. `docs/data-inventory.md` lists what's collected, where, by whom and for how long; it is not legal text and is never shown to users.

### 2026-12-22 — Decisions made while building

- **Data model: monitoring tables** `system_heartbeats` (one row per worker) and `system_events` (rejected webhooks, server errors, alerts sent, restore tests), part of the approved monitoring choice. They hold no client records. They are walled off from the API's database role entirely; only functions that check the caller (worker or studio admin) read or write them. Events are capped at 500 per source an hour and kept 90 days.
- **Thresholds**: the worker is "stopped" after 10 minutes without a check-in; jobs are "late" after 15 minutes and "stuck" (readiness fails) after 30; alerts fire for 5 rejected webhooks from one provider, or 5 server errors, in an hour; a restore test is due every 35 days. Each problem is emailed at most once an hour. Readiness ignores the worker for 10 minutes after the API starts.
- **The restore drill** dumps the live database, restores it into a scratch database on the same server, compares migrations, functions, row counts, row security and policies, and checks the walls as `app_user`. A second command checks a copy restored from Railway's backups. Passing either records a restore test.
- **Export completeness**: the full export now covers all 64 client tables. A test lists every table with an `org_id` and fails if one is neither exported nor excluded with a reason. Excluded: memberships (exported as people), background jobs, and calendar busy times (copied from the person's own calendar). Token and secret columns are left out of the file.
- **Every non-public API route refuses visitors with no session before anything else runs**, so validation answers never reveal a route's shape. The public routes are one list, each with its reason, and a test walks every route.
- **Signed-in changes must carry an `Origin` of the dashboard or portal** (cross-site request forgery), in addition to `SameSite=Lax` cookies. Reading is unaffected.
- **Least data, API-wide**: every text field in requests to organization, workspace, portal, public, studio and account routes is checked for Social Security, bank and card numbers, and refused with the same plain reason. Fields that are ids, codes, tokens, URLs and the DUNS number are skipped. Form answers report the question's name, as the form shows it.
- **Organizations can link their own privacy policy** (`privacyUrl` in branding, https only, set by the studio). It appears first under their widgets and in their portal.
- **Owners' activity log**: owners (and studio admins) can read their organization's audit log in the workspace. It already existed in the API; Phase 8 adds the screen and plain names for every action.
- **Download links always download** (`response-content-disposition: attachment`), so a file can't be opened as a web page from the storage address.
- **Performance indexes** (migration 0014): 23 indexes for lookups from a record to its children that had none, found by checking every foreign key. Columns that only record who did something aren't indexed.
- **Row security checks run once per query** (migration 0015). Policies called role checks such as `app.can_manage(org_id)` for every row; with 5,000 contacts and 20,000 notes, owners' screens took 1 to 2 seconds and staff screens up to 2 seconds per query. Each rewritten check is only true for the current organization, so `f(org_id)` became `org_id = current org AND f(current org)`, which Postgres works out once. Staff checks ("works with this contact", "this case is theirs") became sets computed once per query (`app.assignee_contact_ids()`, `app.my_item_ids()`). Every policy's meaning is unchanged: the 2,000+ permission tests pass unchanged, and a catalog test fails if a new policy is written the slow way. Checks that can be true for other organizations (`has_role`, `has_module`, `has_support_access`, `can_see_studio_work`) were left alone.
- **Duplicate detection** is three matching joins (same email, phone of 7+ digits, or full name) instead of comparing every pair of contacts; it took 1 second at 5,000 contacts and now takes 65 ms.
- **Performance budget**: every measured API call under 300 ms at the 95th percentile on an organization with 5,000 contacts, 2,000 cases, 20,000 notes and 3,000 messages; every widget under 40 KB gzipped (the largest is 7 KB). `scripts/perf-check.cjs` checks both.
- **Sign-in buttons are never disabled before an email is typed**, so keyboard and screen-reader users can find them; pressing one with no email says what's missing.
- **Deviation: the content security policy has no `script-src`.** Next.js's scripts would need nonces on every page (making each page dynamic) or `'unsafe-inline'`, which adds little. It does stop framing, plugins, other form targets and base-URL changes. React escapes what it shows and no page inserts raw HTML.
- **Deviation: no outside penetration test** before launch; recommended within the first year.

### 2026-12-22 — Pull request

- **One pull request holds Phases 0 to 8.** No earlier phase was merged, so the pull request into the default branch carries all of them, including Phase 0's move of the ACTS website into `sites/acts`.
- **Pre-merge checks** are recorded in `docs/launch-checklist.md`: full suite, lint, types, builds, migrations on a new database, dependency audit, a history-wide secret scan, and a review of seed and test data. Two test inputs that used real-looking domains now use example domains.
- **Known limitation recorded:** the least-data check is a pattern match (see `docs/security-review.md`).

## Pricing update

### 2026-12-27 — Pricing update

Approved by Erica on 2026-12-27, with answers to four questions: blocks of human assistant hours, then single hours or another block; digital assistants and usage packages are sellable now; add-ons for tools not built yet wait for the expansion; $125 an hour for overage, retainers included. Migration `0016_pricing_2026_12.sql`, additive only.

- **Plans are data.** Launch $397 (new, 3 pages, 12-month only, $1,500 website), Foundation $697 (2 h), Growth $997 (4 h), Managed $1,797 (8 h), Partner by custom quote (12+ h, no public price) and Site Care + Hosting $200. New plan columns: `price_is_quote`, `annual_discount_percent`, `overage_cents_per_hour`, `allowed_terms`, `website_value_cents` ($1,500 / $3,000 / $6,000) and `setup_fee_cents` ($500, 6-month start). A plan priced by quote can't carry a public price (database check).
- **Partner floor is studio-only.** `studio_internal_rates` holds the Partner floor ($3,500 a month) and assistant wages (VA $20, EA $30 an hour, plus 20% overhead). Only studio admins can read it; no client route, export or portal page returns it, and a test sweeps every client response and the full export for those numbers. Partner can't be started below the floor.
- **Overage is $125 an hour from the plan**, overridable per organization (`limit_overrides`). The old $100 fallback is gone: with no plan, there is no overage rate, and the studio screen offers no extra-time charge.
- **Annual is 10% off 12 months** for subscriptions started from now on (`subscriptions.annual_discount_percent`, copied from the plan at start). Subscriptions started before keep "12 months for the price of 10": `NULL` means the old rule, and their invoices read exactly as before.
- **Existing subscriptions keep their price, term, billing rule and coupon.** Prices are copied onto the subscription at start, as before; nothing in the migration touches a subscription row. NONPROFIT10 is kept (`available_for_new = false`): it stays on the subscriptions that have it, and keeping it on a plan change is allowed, but it can't be added to a new one.
- **Everything besides the plan is one catalog** (`products`): digital assistants (DVA $99, DEA $199, monthly, no annual discount), VA and EA hours ($35 / $50, prepaid blocks of 5, 10 or 20, then single hours or another block), retainers (Studio on Call, Studio Plus, Fractional Strategist; no rollover), creative extras (fixed prices or the approved ranges, branding by quote), usage packages, and tool add-ons (implementation from $250, monitoring from $99 a month). Add-ons for tools not built yet (projects, SOP library, documents, referrals, memberships) are in the catalog but unavailable.
- **Plan inclusions** (`plan_products`): Foundation includes the DVA, with the DEA as a $100 a month upgrade; Growth, Managed and Partner include the DEA (Partner with custom allowances). Launch can buy either.
- **Nothing is charged without the owner's approval.** The studio proposes (`organization_products`); the organization's owner approves or declines on their Billing page, and it shows as a decision on their briefing. The studio can record a written approval it already has instead. Prepaid items (hours, usage, extras) are invoiced on approval and start when paid; monthly items join one "Add-ons and extras" invoice in the billing run.
- **Human assistant and retainer hours are counted apart from plan hours.** Blocks are used oldest first and can't go below zero; owners are emailed at 75%, 90% and 100%, once per threshold. Retainer overage needs an approved request linked to that retainer, and plan time can't use a retainer's approved overage.
- **Add-on tool modules turn on with the add-on** and off when it ends (`app.has_module` counts active add-ons).
- **Unchanged:** five staff users, extra users $10 a month, texting at cost plus 20%, studio hours don't roll over.
- **Limitation: digital usage isn't metered.** Allowances for the digital assistants (AI requests, documents, analyses, summaries, workflows, transcription) are stored and shown, but nothing counts them yet and no usage alerts are sent; the studio tracks usage by hand until the assistants are built.
- **Limitation: no catalog editor screen.** Prices are changed by a migration or by a studio admin in the database (column grants allow price and availability changes only).

## Platform expansion

### 2026-12-28 — Expansion audit and Phase 9

- **Phase 9 plan approved** ("Approve Phase 9 plan"). Built and merged in pull request #6: end-to-end tests of eight existing flows (in CI on pull requests), local setup fixes, re-run security, accessibility and performance checks, the provider readiness table and the launch blockers list.
- **Accessibility fixes approved** separately and merged in pull request #7: the giving page's missing heading, the studio products table scrolling sideways on phones, and that table's screen-reader-only labels showing on screen.
- **Branches:**
  - `claude/eager-einstein-w9acx3` is kept, with no pull request. Its booking-test fix is already in `main` (commit `1826f6d`, from the pricing update); what's left on it is a tidy-up.
  - Deleting `ericalvonn-patch-1` was approved. This session can't delete branches on GitHub, so Erica deletes it there.
  - Every other branch is kept: deleting the merged ones was not approved, and pull request #1 (`ericalvonn-stunning-telegram`) is Erica's to decide.

### 2026-12-28 — Answers to the audit's decisions

- **ACTS is separate from this build.** The ACTS site is live and isn't part of the platform work: no phase changes `sites/acts` or the live site, and the Website Management Center (Phase 15) doesn't depend on it. If ACTS becomes a client after the meeting with Erica, it joins as a client organization like any other, by its own decision.
- **Railway did not deploy** the merges to `main` (pull requests #4 to #7). Production has none of them, including migration 0016. Staging comes first, in Phase 10.
- **Branded portal domains:** Foundation and up. Launch has no portal.
- **Moves between plans are Phase 11 work.** Phase 11 is the expansion that adds new features and moves features from one plan to another. That includes whether Launch gets the startup roadmap and where the new module codes (`projects`, `sops`, `documents`, `kpis`) go. The Phase 11 plan lists each move for approval before any entitlement changes.
- **Launch is after Phase 10,** not after Phase 19 as the brief had it. Phase 10 (staging, live test-mode checks of every provider, restore drill, monitoring, Stripe Connect completion, branded domains) and the other launch blockers in `docs/expansion/ROADMAP_AND_STATUS.md` must pass first. Phases 11 to 19 ship as updates after launch.
  - **Follow-up:** Phase 11 then lands after clients are on their plans. Its plan must say what happens to a client when a feature leaves their plan, for example keeping it until they change plans, or advance notice.
- **On hold:** no staging or Phase 10 work until Erica says her accounts for staging on Railway are ready.
- **Still open:** credit reporting (whether D&B and Experian accept reporting only for organizations that consent).

### 2026-12-31 — Phase 10 go-ahead: domain, providers and legal pages

- **The domain is `theproofandbatter.com`.** Proof & Batter doesn't own `proofandbatter.com`. The marketing site is live at https://theproofandbatter.com on Hostinger, and `proofandbatterco.com` (at Porkbun) forwards to it. The repository's three uses of `proofandbatter.com`, all in `docs/railway.md`, now use `theproofandbatter.com`. The `@proofandbatter` ending of calendar invite IDs isn't a domain and stays, so invites already sent keep updating.
- **Production addresses:** `app.theproofandbatter.com` (dashboard) and `portal.theproofandbatter.com` (portal). DNS for the domain is at Hostinger, not Cloudflare. Claude lists the exact records Railway asks for, and Erica's chat assistant adds them at Hostinger.
- **Database:** Railway Postgres, as built. Supabase isn't used by this platform.
- **File storage:** Cloudflare R2 (`STORAGE_PROVIDER=s3`). One private bucket for staging, and a separate one for production later.
- **Independent backups:** Backblaze B2. A nightly job copies an encrypted Postgres dump and the R2 files to a B2 bucket, encrypted at rest, kept 30 days, using a key limited to that bucket. This is in addition to Railway's daily backups. The restore drill restores staging from the B2 copy as well as from Railway's backup.
- **Email:** Resend is verified for `theproofandbatter.com` (DKIM, and the return-path records on the `send` subdomain, passing). Platform email sends from an address on this domain. Replies go to `info@theproofandbatter.com`, a Hostinger mailbox. Erica creates a separate staging Resend key with sending access only, and puts it in Railway herself.
- **Legal pages are live:** https://theproofandbatter.com/privacy and https://theproofandbatter.com/terms, for `PRIVACY_URL` and `TERMS_URL` (launch blocker 7). The legal name is The Village Oasis LLC, doing business as Proof & Batter, at 13211 Arbor Villa Ln., Houston, TX 77044.
- **Accounts ready:** Railway, Cloudflare (R2), Backblaze B2, Stripe (test mode), Resend, GitHub and Google Workspace.
- **Phase 10 is off hold.** The plan is in `docs/expansion/PHASE_10_PLAN.md`, awaiting approval; no code changes until it is approved.

### 2026-12-31 — Phase 10 plan approved

Approved by Erica ("Approved, Phase 10 plan with your recommendations"), with every recommendation in section A of `docs/expansion/PHASE_10_PLAN.md`:

- **Seed on staging:** a staging marker, `PB_ENVIRONMENT=staging`, lets the seed run. It runs only on a database that holds no organization the seed didn't create; production never has the marker.
- **Staging email** goes only to `theproofandbatter.com` addresses.
- **Platform email sends from** `Proof & Batter <info@theproofandbatter.com>`.
- **Staging addresses:** `staging-app.`, `staging-portal.` and `staging-api.theproofandbatter.com`.
- **Claude:** an Anthropic Console key with a $20 monthly spend limit, using Erica's existing Console credit if there is any.
- **New free accounts:** Sentry (Developer plan) and UptimeRobot.
- **Railway:** the Pro plan, about $20 a month.
- **Branded domains:** Railway custom domains, up to 20 per service.
- **R2 file history:** covered by the nightly B2 copy, since R2 has no versioning.

Approving the plan doesn't approve any merge, production deploy or live payments.

### 2026-12-31 — Railway service settings live on the services

Railway stopped reading `railway.json` files ("Config as code") on 2026-12-01. Erica chose to set each service's build and deploy settings directly on the service ("Set them on the services"), rather than move to Railway's new `.railway/railway.ts` config. The three `apps/*/railway.json` files stay as the record of those settings and must be kept in step with the services by hand. Staging was set up this way on 2026-12-31; production gets the same settings at launch.

### 2026-12-31 — The restore drill uses the B2 copy

The approved plan said the restore drill runs both ways: Railway's backup and the B2 copy, each into a new Postgres service. Railway can restore a volume backup only over the database it came from; a restore into a new service needs its point-in-time recovery, which is off. Erica chose to rely on the B2 drill (`pnpm db:restore-from-b2` into a new, empty Postgres service, checked with the same `verify-restore` checks), which passed on staging on 2026-12-31. Railway's backups stay on for in-place recovery after a real loss; they are never restored over the live database as a drill. Point-in-time recovery was not priced or turned on.

### 2027-01-01 — A QR code on the two-factor setup page

Asked for by Erica. The dashboard draws the setup link as a QR code in the browser with `uqr` (MIT, no dependencies of its own), so the key never goes to an outside QR service. The setup link now writes spaces as `%20` instead of `+`, which some authenticator apps don't read.

### 2027-01-01 — Client payment accounts use Stripe's Accounts v2

Stripe turns Accounts v1 creation off for new platforms, so connecting an organization's payment account failed on staging. Approved by Erica: create accounts and onboarding links with Accounts v2 rather than turn v1 back on. The terms are the same as before: each organization has its own Stripe account with the full dashboard, customers pay it directly, we take no fee, and Stripe collects its fees from the organization and covers a negative balance. Checkout, `accounts.retrieve` and the `account.updated` webhook stay on v1, which works with v2 accounts, so the webhook endpoints don't change. Accounts are created as United States accounts in dollars.

A refusal from Stripe is now a `PaymentsError`: its reason goes to the API's log, and people see a plain message (before, "That request couldn't be read", with nothing logged).

### 2027-01-01 — Sentry reports errors only, rebuilt from an allowed list

Approved by Erica (Phase 10 part 4): `@sentry/node` and `@sentry/nextjs`, on the free Developer plan. Each report is rebuilt from a list of allowed fields rather than cleaned of known bad ones, so a Sentry update that starts collecting something new sends nothing new. Sentry's default collectors, tracing, logs and session replay are all off. Organization names are left out too: `/w/:x/invoices/:x`. Each app has its own project, and a missing `SENTRY_DSN` turns it off.

Browser errors show minified code positions, because source maps aren't uploaded (that needs a Sentry token in the build). Server errors show real files and lines in the API.

### 2027-01-01 — Refunds, disputes and disconnecting (Phase 10 part 5)

Approved by Erica. Money that came back is counted on the payment: refunds plus a lost dispute. Only a payment returned in full reopens its invoice; a part shows as an amount refunded and leaves it paid. This now covers Proof & Batter's own invoices too. A reopened one gets at least seven more days, so a refund never makes a client look late, and the studio voids it if nothing is owed.

- **Disputes** are answered in Stripe, not here. The owners and the studio are emailed when one opens and when it's decided, without the customer's name. A disputed plan payment goes to the studio only. Customers don't see the word "Disputed". A bank inquiry that closes without becoming a dispute counts as won.
- **Disconnecting** closes the payment pages customers have open, within a minute or so. If the client removed the connection in Stripe we can't reach those pages any more; Stripe closes them within a day. Connecting again after that makes a new Stripe account, because we can't get back into the old one. Archiving an organization disconnects its account.
- **Monthly gifts keep running after a disconnect.** They're charged in the organization's own account and donors agreed to them, so the Money page says how many there are and where to stop them, rather than cancelling them silently.

### 2027-01-02 — Clients' own portal addresses (Phase 10 part 6)

Approved by Erica. The studio adds an address like `portal.example.org` on the client's page; plans with the Portal module (Foundation and up) can have one. Three records go to the client: our proof (TXT at `_pb-portal.`) and Railway's two.

- **Waiting, verified, live.** The proof record turns the address on. Links in emails use it only once we've opened the portal through it. Three bad checks in a row turn it back off, and a DNS outage on our side changes nothing.
- **The address is a signpost, not a key.** It shows one organization's pages, and can act only on that organization's portal. Who sees what is still decided by sign-in and row security. Paths keep the organization's name (`portal.example.org/their-name`), so every link works on both addresses.
- **Sign-in links.** Whoever controls an address could read a link that opens on it. So a link opens on a client's address only for someone whose whole account is being that client's customer. Studio admins, staff, owners and people with two organizations get a link to our own portal address.
- **By hand:** adding the address in Railway (20 per service; past that, Cloudflare for SaaS is its own decision). Storage needs no change, because the portal doesn't upload.

### 2027-01-02 — A new look for the dashboard, and ordering from Proof & Batter

Designed with Erica and approved by her as three steps; this is step 1. Steps 2 and 3 follow below, each merged on its own approval.

- **Colors:** orange, teal, white and black, with a cream page. Straight edges. Cormorant Garamond for headings, Instrument Sans for everything else. Light by default, with a dark mode remembered in the browser. Only the dashboard changes; portals and widgets keep each organization's colors.
- **The menu shows every tool at once**, in plain groups, with nothing under Settings. It never scrolls on its own, because a menu that hides its end is easy to get lost in. On phones, four pages sit in a bottom bar and "Everything" opens the rest.
- **Orders** are priced by hand. Asking charges nothing; only the owner approves a price; approval issues a one-time invoice, due in seven days, and doesn't change the plan. A "full upgrade" is the next plan's tools and studio time for one month. The studio switches the modules on and off by hand, because an automatic end date could take tools away in the middle of a project.
- **Group texts stay inside the permission people gave**, which is for reminders and updates about what they booked. So a group is one event's or one day's people, never everyone. Texting offers to everyone would need its own yes from each person and its own carrier registration.
- **The team's calendar entries** are for owners, managers and staff. They stay in the dashboard and aren't copied to Google or Outlook.

### 2027-01-02 — Passwords replace emailed sign-in links

Asked for by Erica. This replaces the magic links chosen on 2026-12-20.

- **Accounts are only ever made by someone else.** Proof & Batter adds a client after approval and payment (the form asks the studio to confirm both). The client then adds its team and its customers. There is no sign-up page, and the sign-up address is closed.
- **The invitation carries a temporary password** (59 bits, stored hashed, good for seven days). Signing in with it allows one thing: creating a password of their own. The API refuses everything else until then. An invitation never replaces a password someone already made.
- **Their own password** has at least 12 characters and can't be an easy guess. Ten wrong tries at one account pause it for 15 minutes.
- **Two-factor sign-in stays** for the studio, owners and managers.
- **A client's own portal address** accepts a password only from people whose whole account is being that client's customer, the same rule as before. Everyone else is pointed to our portal address.
- **There is no "Forgot password?"** (changed the same day, at Erica's request). The account manager sends a temporary password: an owner or manager for the people they look after, the studio for anyone. It works for one sign-in, within seven days. It replaces the old password, signs the person out everywhere, and is in the activity log. Only the studio can send one to someone who also belongs to another organization, so one client can't interrupt another's.
- **Studio admins have nobody above them,** so when the API starts it emails one to any admin with no password. The runbook covers a lone admin who is locked out.
- **The sign-in page** is always dark, with Erica's ampersand rocking on its feet. It stands still for people who ask their device for less motion. Client portals keep each client's own branding.

### 2027-01-02 — Custom newsletters, expenses and taxes

Step 2 of the redesign.

- **Newsletters are designed by hand.** The client sends words, numbers, photos or a finished document. The studio uploads an HTML file or a ZIP. We host its pictures, and check links, names, size, and the unsubscribe link and mailing address the law requires. It becomes a group email, so consent, unsubscribes, limits and the owner's approval work as they already did. The studio can't change one after it's approved.
- **The client sees the real design before approving**, in a frame that can't run scripts. Asking for a change needs a note, which goes to the studio.
- **Expenses** come from a receipt or are typed in. A receipt is a draft until a person checks it, and drafts don't count in any total.
- **Reading receipts automatically costs money, so it's off in production** until Erica turns it on with `RECEIPT_READER=claude`. It then sends the receipt's image to Anthropic. Until then people type the details in.
- **Estimated taxes are for planning only**, and the page says so. They are money received minus expenses, times rates the owner sets. They don't know about deductions, credits, self-employment tax or filing status. Only businesses see them. Federal due dates move past weekends and holidays; state and sales tax dates aren't guessed.
- **The year's folder** is made when it's downloaded and isn't kept: income, expenses, receipts, paid invoices and tax payments. A nonprofit's has gifts by donor and a year-end letter for each, to check and send by hand.

### 2027-01-02 — Changing a website from the dashboard

Step 3 of the redesign.

- **The website stays where it is hosted.** A small script on it asks for what's published here and puts it in the spots the studio marked. This works on any host, including WordPress, without us holding anyone's hosting password. The cost: the page's file keeps its first words underneath, and a first-time visitor on a slow connection may see them for a moment. Downloading the page again writes today's words into the file.
- **The studio picks the spots.** It uploads a page's HTML, ticks the words, buttons and photos a client may change, and puts the marked page back. In page builders, a class marks the spot instead.
- **Only words, links and pictures, never HTML.** Links must be web, email, phone or same-site. A change can't break the page or add code to it.
- **Owners and managers publish. What staff change waits for one of them.** A photo can't be seen by anyone outside until it's published. Every change can be undone, and undoing leaves alone anything changed since.
- **No preview,** at Erica's request: each website is custom, and the form says what each spot is.
- **It's off for every client** until the studio connects their website. It isn't tied to a plan, because the price isn't decided.

### 2027-01-02 — The design follows Erica's prototype, for clients and their customers

Replaces the straight-edged look from step 1. The words on the pages didn't change.

- **Dashboard:** white rounded cards on cream, one plain font, a white menu, and a bar across the top with the page's name, a contact search, the inbox and the light and dark switch. Orange leads, teal helps, black is for buttons. The dashboard carries the sign-in page's feel: its warm black in the dark, its orange glow, its orange main button, and Erica's ampersand in the name.
- **Nothing invented.** The prototype shows tools we don't have (tasks, projects, documents, an assistant). Their places hold what's real: decisions, the next best step, money and the week.
- **Tablets get a strip of icons,** as in the prototype, plus an "Everything" button that opens the menu with its words. Icons alone would lose people.
- **Customer portal:** a menu of what the organization offers, a welcome in the brand's color, and cards. On phones the menu is at the bottom.
- **Dark portals are worked out from each brand** (`packages/ui/src/portal-theme.ts`): the brand's color is mixed in and moved until it's readable, so clients don't choose a second set of colors.
- **Booking, events and giving stay light in a dark portal.** They are the same pieces that sit on a client's website, in that website's colors.
- **The dashboard opens in light,** and each person can choose dark (Erica's choice).
