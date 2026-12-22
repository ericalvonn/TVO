# Proof & Batter Business Suite

The platform behind Proof & Batter: a studio admin, an organization workspace, a member/customer portal and embeddable website widgets, on one API and one Postgres database with walls between organizations.

Build status: **Phase 6 (Money)** is complete. See `DECISIONS.md` for every decision and why.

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

<div data-pb-donate data-org="ORG" data-heading="Give a gift (optional)"></div>
<script src="https://API_HOST/widgets/donate.js" async></script>
```

The diagnostic goes on the studio's own site. It needs no organization, and runs only on origins in the studio organization's `widget_origins` (`STUDIO_SLUG`, default `proof-and-batter`):

```html
<div data-pb-diagnostic data-type="business or nonprofit (optional)"></div>
<script src="https://API_HOST/widgets/diagnostic.js" async></script>
```

The dashboard shows each organization's ready-to-paste code under Booking setup and on each published event.

## Email

Email goes through Resend in production (`EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` on a verified domain); development prints every email to the API log. Point a Resend webhook at `https://API_HOST/api/webhooks/resend` and set `RESEND_WEBHOOK_SECRET` so bounces, complaints and delivery are recorded. To bring email replies back into the inbox, set up Resend receiving on a domain and set `REPLY_DOMAIN` to it. Campaigns go only to people whose latest email-marketing consent is granted, and the owner approves each one.

## Calendars

Bookings appear on each person's connected Google or Microsoft calendar, and busy times there block booking. Set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and `MS_CLIENT_ID`/`MS_CLIENT_SECRET` (redirect URI `${DASHBOARD_URL}/api/calendar/callback`). In development a built-in test calendar stands in for both.

## Diagnostic and roadmap

Twelve questions across five areas, kept as data. The studio edits the wording under Studio → Diagnostic leads → Edit the questions. A public diagnostic scores instantly, emails the results, and creates a lead with a personal roadmap promised within seven business days. Owners and managers can take the same diagnostic in the app.

Roadmap steps are drafted from the answers, the Operating Profile and activity counts, never names, notes or files. Nothing reaches a client until the studio approves it, and every step shows what it is based on. Drafts are written by Claude when `ANTHROPIC_API_KEY` is set (`ROADMAP_MODEL` to change the model, `ROADMAP_DAILY_LIMIT` to cap drafts a day). Without a key, development uses a built-in test drafter and production turns drafting off, so the studio writes steps by hand. The studio converts a lead into an organization, which invites the lead as owner and carries the approved roadmap over.

## The Proof Room

Owners and managers keep results, documents, permits, insurance and stories in an evidence vault; staff can look. Figures can be counted from the workspace (cases resolved, people served, event attendance, appointments kept): each one says exactly how it was counted and stays editable, with the count kept beside any correction. Owners and managers get an email 30 days before a license or insurance expires, and again when it lapses.

An application holds a funder's or buyer's pasted checklist and questions. The checklist shows what's ready, expiring before the due date, or missing, with suggestions from the vault. For each question, Guide me gives tips and matching evidence; Assist me drafts from the vault only, and any sentence without a source, or with a number the vault doesn't hold, is dropped before anyone sees it. Nothing leaves draft until an owner or manager approves it, and approved answers download as a PDF with numbered sources. Drafts use Claude when `ANTHROPIC_API_KEY` is set (`RESPONSE_MODEL` to change the model); otherwise development uses a test drafter and production turns drafting off.

On the Managed plan, portfolios download as a branded PDF and Handle it for me sends a whole application to the studio (one a quarter included). The business credit tracker records the D-U-N-S number, bureau file status, scores the client types in, and supplier accounts, with progress toward three reporting accounts from two suppliers. We never pull credit.

## Money

**Proof & Batter's billing.** Studio admins start and change each organization's subscription under Studio → organization → Billing: plan, term (12-month, 6-month with a $500 setup fee, month to month with the website paid upfront, or a 3-month minimum), monthly or annual (pay 10 months, get 12), founding rate with an end date, coupon (`NONPROFIT10`: 10% off), and extra users at $10 a month beyond five. The plan switches the organization's modules the moment it changes. A daily billing run issues invoices, emails the owner a pay link, and ends cancelled plans. Cancelling early invoices the unpaid share of the included website ($3,000 for 5 pages, $6,000 for 10), spread evenly over the term. Extra studio time is billed at $100 an hour only when approved in writing. Owners see and pay their invoices under Billing; each one keeps a due, paid and days-early-or-late record.

**Client invoices and gifts.** Owners connect their own payment account under Billing → taking payments (Stripe Connect Standard), so customers' and donors' money goes straight to them; Proof & Batter never holds it. Owners and managers write invoices and estimates; sending one emails the customer a signed link where they can see it, pay it, or accept the estimate. An accepted estimate becomes an invoice, with an optional deposit invoice. Nonprofits take one-time and monthly gifts through the donation widget or their portal giving page, and record checks and cash; every gift gets a numbered receipt by email. Nothing is marked paid until the processor's signed webhook says so. Members see their invoices, receipts and gift history in the portal.

Set `PAYMENTS_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` (comma-separate the platform endpoint's and the Connect endpoint's secrets). Point both Stripe webhook endpoints at `https://API_HOST/api/webhooks/payments`, with these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `invoice.paid`, `customer.subscription.deleted` and `account.updated`. In development an in-memory processor stands in, with a test checkout page that charges nothing.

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
