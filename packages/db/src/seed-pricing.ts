import type pg from "pg";

/**
 * Pricing seed (2026-12-27): Bayou Youth (Foundation) has a prepaid Virtual
 * Assistant block with some hours used, a graphics extra waiting for its
 * approval, and the Digital Executive Assistant upgrade on offer. Crumb &
 * Copper has the content scheduling service on offer. Fictional
 * throughout. The subscriptions seeded in phase 6 stand for subscriptions made
 * before the update: they keep their old prices, coupon and annual rule.
 * Skipped once any organization product exists.
 */

type Q = pg.Client;

const one = async <T>(c: Q, text: string, params: unknown[] = []) =>
  (await c.query(text, params)).rows[0] as T;
const id = async (c: Q, text: string, params: unknown[] = []) =>
  (await one<{ id: string }>(c, text, params)).id;
const orgId = (c: Q, slug: string) => id(c, "SELECT id FROM organizations WHERE slug = $1", [slug]);

export async function seedPricing(c: Q): Promise<void> {
  const existing = await one<{ n: string }>(c, "SELECT count(*) AS n FROM organization_products");
  if (Number(existing.n) > 0) return;
  const avery = await id(
    c,
    "SELECT id FROM users WHERE email = 'avery.admin@proofandbatter.example'",
  );
  const owner = await id(
    c,
    "SELECT id FROM users WHERE email = 'olu.owner@bayouyouth.example.org'",
  );
  const by = await orgId(c, "bayou-youth");

  // Bayou Youth bought 10 Virtual Assistant hours three weeks ago and paid for them.
  await c.query("SELECT set_config('app.job_worker', 'on', true)");
  const inv = await one<{ r: string }>(
    c,
    `SELECT app.create_billing_invoice($1, NULL, 'addon', NULL, NULL, 0, app.today() - 14,
       '[{"description": "Virtual Assistant hours, prepaid (10 hours at $35.00 an hour)", "quantity": 10, "unitCents": 3500}]'::jsonb) AS r`,
    [by],
  );
  await c.query("SELECT set_config('app.job_worker', '', true)");
  await c.query("DELETE FROM jobs WHERE kind = 'billing.issued' AND done_at IS NULL");
  await c.query(
    `UPDATE billing_invoices SET issued_on = app.today() - 21, due_on = app.today() - 14,
       status = 'paid', paid_on = app.today() - 20, paid_at = now() - interval '20 days'
     WHERE id = $1`,
    [inv.r],
  );
  const block = await id(
    c,
    `INSERT INTO organization_products (org_id, product_code, status, price_cents, minutes, hourly_rate_cents,
       proposed_by, proposed_at, approval_kind, approved_by, approved_at, invoice_id, starts_on)
     VALUES ($1, 'va_hours', 'active', 35000, 600, 3500, $2, now() - interval '22 days', 'in_app', $3,
             now() - interval '21 days', $4, app.today() - 20)
     RETURNING id`,
    [by, avery, owner, inv.r],
  );
  for (const [daysAgo, minutes, what] of [
    [18, 90, "Volunteer schedule reminders and sign-in sheets"],
    [9, 120, "Spring league registration follow-ups"],
  ] as const) {
    await c.query(
      `INSERT INTO studio_time_entries (org_id, work_date, minutes, category, allowance_minutes, overage_minutes,
         description, created_by, organization_product_id)
       VALUES ($1, app.today() - $2::int, $3, 'product', $3, 0, $4, $5, $6)`,
      [by, daysAgo, minutes, what, avery, block],
    );
  }
  // An extra waiting for Olu's approval.
  await c.query(
    `INSERT INTO organization_products (org_id, product_code, price_cents, note, proposed_by)
     VALUES ($1, 'graphics_4', 15000, 'Spring league flyers', $2)`,
    [by, avery],
  );
  // It is offered the Digital Executive Assistant upgrade.
  await c.query(
    `INSERT INTO organization_products (org_id, product_code, source, price_cents, allowances, proposed_by)
     SELECT $1, 'dea', 'upgrade', 10000, allowances, $2 FROM products WHERE code = 'dea'`,
    [by, avery],
  );
  await c.query(
    `INSERT INTO organization_products (org_id, product_code, price_cents, proposed_by)
     VALUES ($1, 'content_scheduling', 9900, $2)`,
    [await orgId(c, "crumb-and-copper"), avery],
  );
}
