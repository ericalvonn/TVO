# Proof & Batter Business Suite

The platform behind Proof & Batter: a studio admin, an organization workspace, a member/customer portal and embeddable website widgets, on one API and one Postgres database with walls between organizations.

Build status: **Phase 7 (Texting, automations and reporting)** is complete. See `DECISIONS.md` for every decision and why.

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

Fill in the two secrets (each command edits `apps/api/.env` in place):

```bash
sed -i "s#^AUTH_SECRET=.*#AUTH_SECRET=$(openssl rand -base64 48 | tr -d '\n')#" apps/api/.env
```

```bash
sed -i "s#^ENCRYPTION_KEYS=.*#ENCRYPTION_KEYS=k1:$(openssl rand -base64 32)#" apps/api/.env
```

Optional settings in that file are commented out: leave them that way unless you need them, because the API refuses a setting that is present but blank. The database name must end in `_dev`, since setup resets it.

Create a fresh database with roles, migrations and fictional seed data:

```bash
cd apps/api && set -a && . ./.env && set +a && pnpm --filter @pb/db run setup
```

Build the website widgets, which the API serves (run it again after changing `packages/widgets`):

```bash
pnpm --filter @pb/widgets build
```

Start the API, dashboard (http://localhost:3000) and portal (http://localhost:3001):

```bash
pnpm dev
```

Give everyone made up a password (only works on a database whose name ends in `_dev`):

```bash
DEV_PASSWORD='three or four words of yours' pnpm --filter @pb/api dev:passwords
```

Then open http://localhost:3000/sign-in and enter a seed address such as `avery.admin@proofandbatter.example` (studio admin) or `olivia.owner@northside.example.org` (owner). In development, emails print to the API's log.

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

The dashboard shows each organization's ready-to-paste code on the Booking page and on each published event.

## Email

Email goes through Resend in production (`EMAIL_PROVIDER=resend`, `RESEND_API_KEY`, `EMAIL_FROM` on a verified domain); development prints every email to the API log. Point a Resend webhook at `https://API_HOST/api/webhooks/resend` and set `RESEND_WEBHOOK_SECRET` so bounces, complaints and delivery are recorded. To bring email replies back into the inbox, set up Resend receiving on a domain and set `REPLY_DOMAIN` to it. Campaigns go only to people whose latest email-marketing consent is granted, and the owner approves each one.

## Calendars

Bookings appear on each person's connected Google or Microsoft calendar, and busy times there block booking. Set `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` and `MS_CLIENT_ID`/`MS_CLIENT_SECRET` (redirect URI `${DASHBOARD_URL}/api/calendar/callback`). In development a built-in test calendar stands in for both.

## Diagnostic and roadmap

Twelve questions across five areas, kept as data. The studio edits the wording under Studio → Diagnostics. A public diagnostic scores instantly, emails the results, and creates a lead with a personal roadmap promised within seven business days. Owners and managers can take the same diagnostic in the app.

Roadmap steps are drafted from the answers, the Operating Profile and activity counts, never names, notes or files. Nothing reaches a client until the studio approves it, and every step shows what it is based on. Drafts are written by Claude when `ANTHROPIC_API_KEY` is set (`ROADMAP_MODEL` to change the model, `ROADMAP_DAILY_LIMIT` to cap drafts a day). Without a key, development uses a built-in test drafter and production turns drafting off, so the studio writes steps by hand. The studio converts a lead into an organization, which invites the lead as owner and carries the approved roadmap over.

## The Proof Room

Owners and managers keep results, documents, permits, insurance and stories in an evidence vault; staff can look. Figures can be counted from the workspace (cases resolved, people served, event attendance, appointments kept): each one says exactly how it was counted and stays editable, with the count kept beside any correction. Owners and managers get an email 30 days before a license or insurance expires, and again when it lapses.

An application holds a funder's or buyer's pasted checklist and questions. The checklist shows what's ready, expiring before the due date, or missing, with suggestions from the vault. For each question, Guide me gives tips and matching evidence; Assist me drafts from the vault only, and any sentence without a source, or with a number the vault doesn't hold, is dropped before anyone sees it. Nothing leaves draft until an owner or manager approves it, and approved answers download as a PDF with numbered sources. Drafts use Claude when `ANTHROPIC_API_KEY` is set (`RESPONSE_MODEL` to change the model); otherwise development uses a test drafter and production turns drafting off.

On the Managed plan, portfolios download as a branded PDF and Handle it for me sends a whole application to the studio (one a quarter included). The business credit tracker records the D-U-N-S number, bureau file status, scores the client types in, and supplier accounts, with progress toward three reporting accounts from two suppliers. We never pull credit.

## Money

**Proof & Batter's billing.** Plans and prices are data (`plans`, `products`), changed by migration. Studio admins start and change each organization's subscription under Studio → organization → Billing: plan (Launch, Foundation, Growth, Managed, Partner by custom quote, or Site Care + Hosting), the terms that plan allows (12-month; 6-month with a $500 setup fee; month to month with the website paid upfront), monthly or annual (10% off 12 months, paid upfront; subscriptions started before 2026-12-27 keep "12 months for the price of 10"), founding rate with an end date, coupon, and extra users at $10 a month beyond five. Retired coupons (`NONPROFIT10`) stay on the subscriptions that have them but can't be added. The plan switches the organization's modules the moment it changes. A daily billing run issues invoices, emails the owner a pay link, and ends cancelled plans. Cancelling early invoices the unpaid share of the included website ($1,500, $3,000 or $6,000), spread evenly over the term. Extra studio time is billed at the plan's rate ($125 an hour) only when approved in writing. The same screen offers digital assistants, prepaid VA and EA hours, retainers, creative extras, usage packages and tool add-ons; the organization's owner approves each on their Billing page before anything is charged, and is emailed at 75%, 90% and 100% of prepaid hours. Owners see and pay their invoices under Billing; each one keeps a due, paid and days-early-or-late record.

**Client invoices and gifts.** Owners connect their own payment account under Billing → taking payments (Stripe Connect Standard), so customers' and donors' money goes straight to them; Proof & Batter never holds it. Owners and managers write invoices and estimates; sending one emails the customer a signed link where they can see it, pay it, or accept the estimate. An accepted estimate becomes an invoice, with an optional deposit invoice. Nonprofits take one-time and monthly gifts through the donation widget or their portal giving page, and record checks and cash; every gift gets a numbered receipt by email. Nothing is marked paid until the processor's signed webhook says so. Members see their invoices, receipts and gift history in the portal.

Set `PAYMENTS_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET` (comma-separate the platform endpoint's and the Connect endpoint's secrets). Point both Stripe webhook endpoints at `https://API_HOST/api/webhooks/payments`, with these events: `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `invoice.paid`, `customer.subscription.deleted` and `account.updated`. In development an in-memory processor stands in, with a test checkout page that charges nothing.

## Texting, automations and reports

**Texting.** Twilio sends and receives texts, called directly over its REST API (no SDK). Before an organization texts anyone, carriers must approve its business (brand) and what it texts about (campaign). Studio admins record each step under Studio → organization → Texting registration, with the sending number, the Twilio Messaging Service, the HELP contact and quiet hours (9 PM to 8 AM by default, in the organization's time zone). Texting stays off until both steps are approved and a number is set; owners follow along on their Texting page and setup checklist.

People agree to texts with the exact wording shown, for example with the booking widget's "Text me reminders" box, and texts go only to the number they agreed at. Every text is checked again just before it goes: consent, registration, quiet hours (texts wait; reminders that would arrive too late are skipped). STOP, START and HELP from any phone are recorded against every contact with that number; Twilio answers them itself on long codes, and the app replies only when the provider doesn't. Each text's price comes from Twilio and is billed monthly at cost plus 20%, once an organization's texting for the month reaches $1.

Set `SMS_PROVIDER=twilio`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `API_PUBLIC_URL` (the API's public address; Twilio signs the URL it calls). In Twilio, point each Messaging Service's incoming messages and the delivery status callback at `https://API_HOST/api/webhooks/sms`, and set the HELP wording under Advanced Opt-Out. Development and tests use an in-memory provider; production without Twilio refuses to send rather than drop texts.

**Automations.** Four built-in recipes, switched on by the studio per organization: follow up on new inquiries (email, Managed plan), appointment reminders by text, event registration confirmation (a note in the email and a text), and a feedback request when a request is resolved (email, Managed plan). Owners see what each one does and how often it ran under Automations.

**Orders from Proof & Batter.** Owners and managers ask for a one-time upgrade (everything in the next plan for a month, or single pieces from the price list) or merchandise, with artwork, under Order from us. The studio is emailed and sends a price under Studio → Orders; the owner approves it, which issues a one-time invoice; work starts once it's paid. For a full upgrade, the studio switches the extra modules on and off by hand on the client's page.

**Calendar.** One month view of appointments, published events, work that's due, and what the team adds itself (`calendar_entries`: bills and anything else).

**Group texts.** The yes people give covers texts about what they booked, so a group is everyone signed up for one coming event or booked on one day, and only those who said yes. News and offers go by email.

**The dashboard's look** lives in `apps/dashboard/app/dashboard.css`, on top of the shared `--pb-*` variables in `packages/ui`. Light and dark are remembered in the browser. Portals and widgets keep each organization's own colors.

**Monthly report.** On the first of each month the worker builds last month's report for each organization and emails owners a plain-language summary with a link. Owners see this month so far and past months under Reports. **Studio home**: what is waiting on the studio (orders, requests, leads), then monthly recurring revenue, clients by plan, studio hours, texting status, and clients who may leave (past-due invoice, cancelling, no activity in 30 days, term ending within 60 days, over hours).

## Launch readiness

**Files** are stored in any S3-compatible bucket (Cloudflare R2, AWS S3, Backblaze B2), called directly with signed requests (no SDK): set `STORAGE_PROVIDER=s3` and the `S3_*` variables. Uploads go straight from the browser to the bucket; downloads are short-lived links that always download, never open in the browser.

**Monitoring.** `/api/health` says the API reaches its database; `/api/health/ready` also checks that the background worker checked in recently and no job is stuck, for an outside uptime checker. Every 5 minutes the API emails studio admins (or `ALERT_EMAILS`) about a stopped worker, late or failed jobs, rejected webhooks, a run of server errors, an overdue restore test, or missing legal links, once an hour per problem. Studio → System health shows it all.

**Backups.** `pnpm --filter @pb/db restore-drill` backs up the database, restores the copy, and checks it (migrations, functions, rows, row security, and the walls between organizations); `verify-restore <url>` checks a copy restored from Railway's own backups. See `docs/operations.md`.

**Legal links.** `PRIVACY_URL` and `TERMS_URL` appear in every footer, sign-in screen, the portal and every widget; each organization can add its own privacy policy (Studio → organization). `docs/data-inventory.md` is an outline for the attorney writing them.

**Owners' activity log** (Activity log in the workspace menu) shows sign-ins, sensitive views, role changes, exports and studio support access.

Before launch, see `docs/launch-checklist.md`, `docs/security-review.md` and, for tax and financial clients, `docs/information-security.md`.

## Checks

```bash
pnpm lint && pnpm typecheck && pnpm test
```

Tests create their own databases (`pb_db_test`, `pb_api_test`) on the server in `TEST_DATABASE_ADMIN_URL` (default `postgres://postgres@localhost:5432/postgres`).

End-to-end tests drive the main flows in a real browser: studio sign-in with two-factor and adding an organization, booking, a guardian registering a child, paying an invoice on the test checkout, approving a studio proposal, drafting and approving a Proof Room answer, a portal message, and the owner's full export. They build their own fresh database (`pb_e2e_dev`), start the API, dashboard and portal on ports 4000, 3000 and 3001, and use the development stand-in for every outside service:

```bash
pnpm e2e
```

They run on every pull request in CI. Flows with public screens also run at 390px.

The accessibility audit and the performance check run against the stack with fresh seed data. Use production builds for the accessibility audit (`pnpm --filter @pb/dashboard --filter @pb/portal build`, then `next start` in each app), because the development servers add a toolbar of their own:

```bash
MAIL_LOG=api.log node scripts/a11y-audit.cjs
```

```bash
DATABASE_URL=postgres://postgres@localhost:5432/pb_dev MAIL_LOG=api.log node scripts/perf-check.cjs
```

The first signs in as each seed persona and checks every screen at 390px and desktop with axe (WCAG 2.2 AA), plus one main heading, no sideways scrolling and 44px touch targets. It also checks the portal's public pages, which embed the booking, events and donation widgets; set `SITE_URL` to also check a folder of test pages that embed each widget the way a client's site would. The second adds thousands of fictional records to Northside, times the busiest API calls and checks widget sizes; reset with `pnpm --filter @pb/db setup` afterwards.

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
