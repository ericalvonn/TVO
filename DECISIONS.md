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
