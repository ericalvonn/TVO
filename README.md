# Proof & Batter Business Suite

The platform behind Proof & Batter: a studio admin, an organization workspace, a member/customer portal and embeddable website widgets, on one API and one Postgres database with walls between organizations.

Build status: **Phase 0 (Foundation)** is complete. See `DECISIONS.md` for every decision and why.

## Layout

```
apps/api            Fastify API: sign-in, organizations, people, support access, audit log
apps/dashboard      Studio admin + organization workspace (Next.js)
apps/portal         Member / customer portal, branded per organization (Next.js)
packages/db         SQL migrations, row-level security, seed data, typed client
packages/providers  Email, SMS, payments, storage, calendar interfaces (+ fakes)
packages/ui         Design tokens, base CSS, brand validation with contrast checks
packages/widgets    Website widgets (Phase 1)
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
