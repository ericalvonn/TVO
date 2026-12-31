import pg from "pg";
import { SEED_COUPONS, SEED_ORGS, SEED_PLANS, SEED_STUDIO_ADMINS } from "./seed-data.js";
import { seedPhase1 } from "./seed-phase1.js";
import { seedPhase2 } from "./seed-phase2.js";
import { seedPhase3 } from "./seed-phase3.js";
import { seedPhase4 } from "./seed-phase4.js";
import { seedPhase5 } from "./seed-phase5.js";
import { seedPhase6 } from "./seed-phase6.js";
import { seedPhase7 } from "./seed-phase7.js";
import { seedPricing } from "./seed-pricing.js";

const SEED_SLUGS = SEED_ORGS.map((o) => o.slug);

/** Slugs of organizations in the database that the seed didn't create. */
async function foreignOrgs(client: pg.Client): Promise<string[]> {
  const r = await client.query<{ slug: string }>(
    "SELECT slug FROM organizations WHERE NOT (slug = ANY($1::text[])) ORDER BY slug LIMIT 5",
    [SEED_SLUGS],
  );
  return r.rows.map((x) => x.slug);
}

/**
 * The seed never runs in production. The one exception is a staging copy,
 * marked by PB_ENVIRONMENT=staging (production never has it), and only while
 * the database holds no organization the seed didn't create.
 */
async function assertSeedAllowed(client: pg.Client): Promise<void> {
  if (process.env.NODE_ENV !== "production") return;
  if (process.env.PB_ENVIRONMENT !== "staging")
    throw new Error("Refusing to seed a production database.");
  const foreign = await foreignOrgs(client);
  if (foreign.length)
    throw new Error(
      `Refusing to seed: this database holds organizations the seed didn't create (${foreign.join(", ")}).`,
    );
}

/**
 * Loads fictional seed data with an administrator connection. Idempotent:
 * re-running updates rows in place. Never run against production.
 */
export async function seed(adminUrl: string): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await assertSeedAllowed(client);
    await client.query("BEGIN");
    for (const p of SEED_PLANS) {
      await client.query(
        `INSERT INTO plans (code, name, monthly_price_cents, price_is_minimum, studio_minutes, website_pages,
                            includes_platform, modules, limits, sort_order, price_is_quote, allowed_terms,
                            website_value_cents)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, monthly_price_cents = EXCLUDED.monthly_price_cents,
           price_is_minimum = EXCLUDED.price_is_minimum, studio_minutes = EXCLUDED.studio_minutes,
           website_pages = EXCLUDED.website_pages, includes_platform = EXCLUDED.includes_platform,
           modules = EXCLUDED.modules, limits = EXCLUDED.limits, sort_order = EXCLUDED.sort_order,
           price_is_quote = EXCLUDED.price_is_quote, allowed_terms = EXCLUDED.allowed_terms,
           website_value_cents = EXCLUDED.website_value_cents`,
        [
          p.code,
          p.name,
          p.monthly_price_cents,
          p.price_is_minimum,
          p.studio_minutes,
          p.website_pages,
          p.includes_platform,
          p.modules,
          JSON.stringify(p.limits),
          p.sort_order,
          p.price_is_quote,
          p.allowed_terms,
          p.website_value_cents,
        ],
      );
    }
    for (const c of SEED_COUPONS) {
      await client.query(
        `INSERT INTO coupons (code, name, percent_off, applies_to, available_for_new) VALUES ($1,$2,$3,$4,$5)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, percent_off = EXCLUDED.percent_off,
           applies_to = EXCLUDED.applies_to, available_for_new = EXCLUDED.available_for_new`,
        [c.code, c.name, c.percent_off, c.applies_to, c.available_for_new],
      );
    }

    const upsertUser = async (email: string, name: string, studioAdmin = false) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO users (email, name, email_verified, platform_role) VALUES ($1, $2, true, $3)
         ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name,
           platform_role = COALESCE(EXCLUDED.platform_role, users.platform_role)
         RETURNING id`,
        [email, name, studioAdmin ? "studio_admin" : null],
      );
      return rows[0]!.id;
    };

    for (const a of SEED_STUDIO_ADMINS) await upsertUser(a.email, a.name, true);

    for (const o of SEED_ORGS) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO organizations (slug, name, type, plan_code, module_overrides, labels, branding, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
         ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, type = EXCLUDED.type, plan_code = EXCLUDED.plan_code,
           module_overrides = EXCLUDED.module_overrides, labels = EXCLUDED.labels, branding = EXCLUDED.branding,
           status = EXCLUDED.status
         RETURNING id`,
        [
          o.slug,
          o.name,
          o.type,
          o.plan_code,
          JSON.stringify(o.module_overrides ?? {}),
          JSON.stringify(o.labels),
          JSON.stringify(o.branding),
          o.status,
        ],
      );
      const orgId = rows[0]!.id;
      for (const person of o.people) {
        const userId = await upsertUser(person.email, person.name);
        await client.query(
          `INSERT INTO memberships (org_id, user_id, role, status) VALUES ($1, $2, $3, 'active')
           ON CONFLICT (org_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'active'`,
          [orgId, userId, person.role],
        );
      }
    }
    await seedPhase1(client);
    await seedPhase2(client);
    await seedPhase3(client);
    await seedPhase4(client);
    await seedPhase5(client);
    await seedPhase6(client);
    await seedPhase7(client);
    await seedPricing(client);
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  } finally {
    await client.end();
  }
}

/**
 * Railway's pre-deploy step on every service. Outside staging it does nothing.
 * On staging it loads the seed once, into an empty database, and skips on later
 * deploys so test changes made on staging are kept. It stops the deploy if the
 * database holds organizations but none from the seed.
 */
export async function seedStaging(
  adminUrl: string,
  log: (line: string) => void = () => {},
): Promise<"skipped" | "already" | "loaded"> {
  if (process.env.PB_ENVIRONMENT !== "staging") {
    log("Not a staging environment: seed skipped.");
    return "skipped";
  }
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const r = await client.query<{ seeded: boolean; any: boolean }>(
      `SELECT EXISTS (SELECT 1 FROM organizations WHERE slug = ANY($1::text[])) AS seeded,
              EXISTS (SELECT 1 FROM organizations) AS any`,
      [SEED_SLUGS],
    );
    const { seeded, any } = r.rows[0]!;
    if (seeded) {
      log("Staging seed already loaded: skipped.");
      return "already";
    }
    if (any)
      throw new Error(
        "Refusing to seed staging: the database holds organizations but none from the seed.",
      );
  } finally {
    await client.end();
  }
  await seed(adminUrl);
  log("Staging seed loaded.");
  return "loaded";
}
