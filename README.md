# Proof & Batter Business Suite

The platform behind Proof & Batter: a studio admin, an organization workspace, a member/customer portal and embeddable website widgets, on one API and one Postgres database with walls between organizations.

Build status: **Phase 3 (Communication)** is complete. See `DECISIONS.md` for every decision and why.

## Layout

```
apps/api            Fastify API: sign-in, organizations, CRM, booking, events, background jobs
apps/dashboard      Studio admin + organization workspace (Next.js)
apps/portal         Member / customer portal, branded per organization (Next.js)
packages/db         SQL migrations, row-level security, seed data, typed client
packages/providers  Email, SMS, payments, storage, calendar interfaces (+ fakes)
packages/ui         Design tokens, base CSS, brand validation with contrast checks
packages/widgets    Website widgets: request form, booking, events
sites/acts          ACTS website (separate npm project, deployed to Hostinger)
```

## Run it locally

You need Node 22, pnpm 10 and Postgres 16.

```bash
pnpm install
cp apps/api/.env.example apps/api/.env   # then fill in AUTH_SECRET and ENCRYPTION_KEYS
```

Create a fresh database with roles, migrations and fictional seed data:

```bash
cd apps/api && set -a && . ./.env && set +a && pnpm --filter @pb/db run setup
```

Start the API, dashboard (http://localhost:3000) and portal (http://localhost:3001):

```bash
pnpm dev
```

Sign in at http://localhost:3000/sign-in with a seed address such as `avery.admin@proofandbatter.example` (studio admin) or `olivia.owner@northside.example.org` (owner). In development, emails print to the API's log, so copy the sign-in link from there.

## Website widgets

Each organization pastes one snippet into its site. The API serves the scripts; calls are allowed only from origins in the organization's `widget_origins` setting.

```html
<div data-pb-request data-org="ORG" data-form="FORM"></div>
<script src="https://API_HOST/widgets/request.js" async></script>

<div data-pb-booking data-org="ORG" data-service="SERVICE (optional)"></div>
<script src="https://API_HOST/widgets/booking.js" async></script>

<div data-pb-events data-org="ORG" data-event="EVENT (optional)"></div>
<script src="https://API_HOST/widgets/events.js" async></script>

<div data-pb-newsletter data-org="ORG" data-heading="Stay in the loop (optional)"></div>
<script src="https://API_HOST/widgets/newsletter.js" async></script>
```

The dashboard shows each organization's ready-to-paste code under Booking setup and on each published event.

## Email

Email goes through Resend in production (`EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` on a verified domain); development prints every email to the API log. Point a Resend webhook at `https://API_HOST/api/webhooks/resend` and set `RESEND_WEBHOOK_SECRET` so bounces, complaints and delivery are recorded. To bring email replies back into the inbox, set up Resend receiving on a domain and set `REPLY_DOMAIN` to it. Campaigns go only to people whose latest email-marketing consent is granted, and the owner approves each one.

## Calendars

Bookings appear on each person's connected Google or Microsoft calendar, and busy times there block booking. Set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and `MS_CLIENT_ID`/`MS_CLIENT_SECRET` (redirect URI `${DASHBOARD_URL}/api/calendar/callback`). In development a built-in test calendar stands in for both.

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm test
```

Tests create their own databases (`pb_db_test`, `pb_api_test`) on the server in `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres@localhost:5432/postgres`).

## Seed data

All fictional, using reserved example domains:

| Organization                 | Type                             | Plan       | People                                   |
| ---------------------------- | -------------------------------- | ---------- | ---------------------------------------- |
| Proof & Batter               | Studio                           | —          | 2 studio admins                          |
| Northside Neighbors Alliance | Nonprofit with cases and members | Growth     | owner, manager, staff, volunteer, member |
| Bayou Youth Collective       | Youth nonprofit with events      | Foundation | owner, manager, staff, volunteer, parent |
| Magnolia Mobile Notary       | Business with bookings           | Foundation | owner, customer                          |
| Crumb & Copper Bakery        | Business with campaigns          | Growth     | owner, manager, staff, customer          |

## Deploying

See `docs/railway.md`.
