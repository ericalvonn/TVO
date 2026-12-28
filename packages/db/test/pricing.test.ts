/**
 * The pricing approved on 2026-12-27: plan prices, terms and the 10% annual
 * discount; $125 overage; Partner by quote; the retired nonprofit coupon;
 * assistants, hour blocks, retainers, creative extras, tool add-ons and usage
 * packages; hours kept apart from plan hours; and studio-only wages.
 * Existing subscriptions keep what they had.
 * Seed: the phase 6 subscriptions stand for ones made before the update.
 * Bayou Youth (Foundation) has a paid 10-hour Virtual Assistant block with
 * 210 minutes used, a graphics extra waiting for approval, and the DEA upgrade
 * on offer.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MIGRATIONS_DIR } from "../src/migrate.js";
import { SEED_PLANS } from "../src/seed-data.js";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const rows = <T = Row>(o: Out) => (o.ok ? (o.rows as T[]) : []);
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);
const message = (o: Out) => (o.ok ? "" : o.message);

const BAYOU = "bayou-youth";
const MAG = "magnolia-notary";
const OLU = "olu.owner@bayouyouth.example.org";
const owner = { user: P.owner, org: A };
const manager = { user: P.manager, org: A };
const staff = { user: P.staff, org: A };
const studioA = { user: P.studio, org: A };
const studioBayou = { user: P.studio, org: BAYOU };
const studioMag = { user: P.studio, org: MAG };
const olu = { user: OLU, org: BAYOU };
const worker = { user: null, worker: true };

const live = async (s: Scenario, slug: string) =>
  (
    await s.admin<{ id: string }>(
      `SELECT x.id FROM subscriptions x JOIN organizations o ON o.id = x.org_id
       WHERE o.slug = $1 AND x.status IN ('active', 'cancelled')`,
      [slug],
    )
  )[0]!.id;
/** Ends Magnolia's subscription so a new one can start. */
const freeMagnolia = async (s: Scenario) => {
  const org = await s.orgId(MAG);
  await s.admin("UPDATE subscriptions SET status = 'ended', ended_at = now() WHERE org_id = $1", [
    org,
  ]);
  return org;
};
const start = (s: Scenario, org: string, p: Row) =>
  s.as(studioMag, "SELECT app.start_subscription($1, $2) AS id", [org, JSON.stringify(p)]);
const propose = async (s: Scenario, slug: string, p: Row) =>
  s.as({ user: P.studio, org: slug }, "SELECT app.propose_product($1, $2) AS id", [
    await s.orgId(slug),
    JSON.stringify(p),
  ]);
const product = async (s: Scenario, id: string) =>
  (await s.admin<Row>("SELECT * FROM organization_products WHERE id = $1", [id]))[0]!;
const invoiceLines = async (s: Scenario, invoice: string) =>
  s.admin<{ description: string; quantity: number; unit_cents: number; amount_cents: number }>(
    "SELECT description, quantity, unit_cents, amount_cents FROM billing_invoice_lines WHERE invoice_id = $1 ORDER BY position",
    [invoice],
  );

describe("the plan catalog", () => {
  it("has the approved prices, studio time, pages, terms and website values", async () => {
    await scenario(async (s) => {
      const plans = await s.admin<Row>(
        `SELECT code, name, monthly_price_cents, price_is_quote, price_is_minimum, studio_minutes, website_pages,
                allowed_terms, website_value_cents, setup_fee_cents, overage_cents_per_hour,
                annual_discount_percent::float AS annual
         FROM plans ORDER BY sort_order`,
      );
      expect(
        plans.map((p) => [p.code, p.monthly_price_cents, p.studio_minutes, p.website_pages]),
      ).toEqual([
        ["site_care", 20_000, 30, 0],
        ["launch", 39_700, 0, 3],
        ["foundation", 69_700, 120, 5],
        ["growth", 99_700, 240, 5],
        ["managed", 179_700, 480, 10],
        ["partner", 0, 720, 10],
      ]);
      const by = Object.fromEntries(plans.map((p) => [p.code, p]));
      expect(by.site_care!.name).toBe("Site Care + Hosting");
      expect(by.partner).toMatchObject({ price_is_quote: true, price_is_minimum: false });
      expect(by.launch!.allowed_terms).toEqual(["12_month"]);
      expect(by.foundation!.allowed_terms).toEqual([
        "12_month",
        "6_month",
        "month_to_month",
        "3_month_min",
      ]);
      expect(plans.map((p) => p.website_value_cents)).toEqual([
        0, 150_000, 300_000, 300_000, 600_000, 600_000,
      ]);
      for (const p of plans) {
        expect(p).toMatchObject({
          overage_cents_per_hour: 12_500,
          setup_fee_cents: 50_000,
          annual: 10,
        });
      }
    });
  });

  it("is the same in the migration (for production) as in the seed", async () => {
    const sql = await readFile(path.join(MIGRATIONS_DIR, "0016_pricing_2026_12.sql"), "utf8");
    const from = sql.indexOf("INSERT INTO plans");
    const insert = sql.slice(
      from,
      sql.indexOf("updated_at = now();", from) + "updated_at = now()".length,
    );
    await scenario(async (s) => {
      // Scramble the seeded rows, then let the migration's own statement write them again.
      await s.admin(
        "UPDATE plans SET name = 'x', monthly_price_cents = 0, price_is_quote = false, modules = '{}', limits = '{}', allowed_terms = '{6_month}', website_value_cents = 1",
      );
      await s.admin(insert);
      const plans = await s.admin<Row>(
        `SELECT code, name, monthly_price_cents, price_is_minimum, price_is_quote, studio_minutes, website_pages,
                includes_platform, modules, limits, sort_order, allowed_terms, website_value_cents
         FROM plans ORDER BY sort_order`,
      );
      const norm = (p: Row) => ({ ...p, modules: [...(p.modules as string[])].sort() });
      expect(plans.map(norm)).toEqual(SEED_PLANS.map((p) => norm(p as unknown as Row)));
    });
  });

  it("charges $125 an hour for overage on every plan, with no hardcoded fallback", async () => {
    await scenario(async (s) => {
      expect(
        await s.admin("SELECT code FROM plans WHERE limits ? 'overage_cents_per_hour'"),
      ).toEqual([]);
      const summary = first<{ r: Row }>(
        await s.as(owner, "SELECT app.studio_time_summary($1) AS r", [await s.orgId(A)]),
      ).r;
      expect(summary).toMatchObject({ allowanceMinutes: 240, overageCentsPerHour: 12_500 });
      // The studio can set an organization's own allowance and rate (a Partner's "720 or more").
      await s.admin(
        `UPDATE organizations SET limit_overrides = '{"studio_minutes": 900, "overage_cents_per_hour": 11000}'
         WHERE slug = $1`,
        [A],
      );
      const custom = first<{ r: Row }>(
        await s.as(owner, "SELECT app.studio_time_summary($1) AS r", [await s.orgId(A)]),
      ).r;
      expect(custom).toMatchObject({ allowanceMinutes: 900, overageCentsPerHour: 11_000 });
    });
  });

  it("is readable by anyone signed in, and Partner shows no price", async () => {
    await scenario(async (s) => {
      const plans = rows<Row>(
        await s.as(
          staff,
          "SELECT code, monthly_price_cents, price_is_quote FROM plans WHERE code = 'partner'",
        ),
      );
      expect(plans).toEqual([{ code: "partner", monthly_price_cents: 0, price_is_quote: true }]);
    });
  });
});

describe("subscriptions made before the update keep their terms", () => {
  it("keep their list price, founding rate and coupon", async () => {
    await scenario(async (s) => {
      const id = await live(s, A);
      const price = first<{ r: Row }>(
        await s.as(owner, "SELECT app.subscription_price($1, app.today()) AS r", [id]),
      ).r;
      // Northside is on Growth (now $997) at its own $697 list, $597 founding rate and NONPROFIT10.
      expect(price).toMatchObject({
        baseCents: 59_700,
        founding: true,
        couponPercent: 10,
        discountCents: 5_970,
      });
      const [row] = await s.admin<Row>(
        "SELECT list_price_cents, coupon_code, annual_discount_percent FROM subscriptions WHERE id = $1",
        [id],
      );
      expect(row).toEqual({
        list_price_cents: 69_700,
        coupon_code: "NONPROFIT10",
        annual_discount_percent: null,
      });
    });
  });

  it("an annual subscription from before keeps 12 months for the price of 10", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      const avery = await s.userId(P.studio);
      const [sub] = await s.admin<{ id: string }>(
        `INSERT INTO subscriptions (org_id, plan_code, term, billing, starts_on, list_price_cents, website_value_cents, created_by)
         VALUES ($1, 'foundation', '12_month', 'annual', app.today(), 39700, 300000, $2) RETURNING id`,
        [org, avery],
      );
      const price = first<{ r: Row }>(
        await s.as(studioMag, "SELECT app.subscription_price($1, app.today()) AS r", [sub!.id]),
      ).r;
      expect(price).toMatchObject({
        annualRule: "ten_for_twelve",
        periodCents: 397_000,
        periodMonths: 12,
      });
      first(await s.as(worker, "SELECT app.run_billing() AS r"));
      const [inv] = await s.admin<{ id: string; total_cents: number }>(
        "SELECT id, total_cents FROM billing_invoices WHERE subscription_id = $1",
        [sub!.id],
      );
      expect(inv!.total_cents).toBe(397_000);
      const lines = await invoiceLines(s, inv!.id);
      expect(lines[0]!.description).toContain("12 months for the price of 10");
      expect(lines[0]).toMatchObject({ quantity: 10, unit_cents: 39_700 });
    });
  });

  it("a subscription that has the retired coupon keeps it when other things change", async () => {
    await scenario(async (s) => {
      const id = await live(s, A);
      first(
        await s.as(studioA, "SELECT app.update_subscription($1, $2)", [
          id,
          JSON.stringify({ couponCode: "NONPROFIT10", extraUsers: 1 }),
        ]),
      );
      const [row] = await s.admin<Row>(
        "SELECT coupon_code, extra_users FROM subscriptions WHERE id = $1",
        [id],
      );
      expect(row).toEqual({ coupon_code: "NONPROFIT10", extra_users: 1 });
      // The coupon is retired, not deleted.
      expect(
        await s.admin("SELECT active, available_for_new FROM coupons WHERE code = 'NONPROFIT10'"),
      ).toEqual([{ active: true, available_for_new: false }]);
    });
  });
});

describe("new subscriptions", () => {
  it("annual is 10% off 12 months, shown as its own line", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      const id = first<{ id: string }>(
        await start(s, org, { planCode: "growth", term: "12_month", billing: "annual" }),
      ).id;
      const price = first<{ r: Row }>(
        await s.as(studioMag, "SELECT app.subscription_price($1, app.today()) AS r", [id]),
      ).r;
      // $997 x 12 = $11,964, less 10% ($1,196.40) = $10,767.60.
      expect(price).toMatchObject({
        annualRule: "percent",
        annualDiscountPercent: 10,
        annualDiscountCents: 119_640,
        periodCents: 1_076_760,
      });
      first(await s.as(worker, "SELECT app.run_billing() AS r"));
      const [inv] = await s.admin<{ id: string; total_cents: number }>(
        "SELECT id, total_cents FROM billing_invoices WHERE subscription_id = $1",
        [id],
      );
      expect(inv!.total_cents).toBe(1_076_760);
      const lines = await invoiceLines(s, inv!.id);
      expect(lines.map((l) => [l.quantity, l.unit_cents])).toEqual([
        [12, 99_700],
        [1, -119_640],
      ]);
      expect(lines[1]!.description).toContain("10% off");
    });
  });

  it("annual is only for a 12-month term", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      expect(
        code(await start(s, org, { planCode: "growth", term: "6_month", billing: "annual" })),
      ).toBe("23514");
    });
  });

  it("refuse the retired nonprofit coupon, and any inactive or unknown one", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      const r = await start(s, org, { planCode: "foundation", couponCode: "NONPROFIT10" });
      expect([code(r), message(r)]).toEqual(["PB422", "coupon_unavailable"]);
      expect(code(await start(s, org, { planCode: "foundation", couponCode: "MADEUP" }))).toBe(
        "PB422",
      );
      await s.admin(
        "INSERT INTO coupons (code, name, percent_off, applies_to, active) VALUES ('OLD5', 'Old', 5, 'plans', false)",
      );
      expect(code(await start(s, org, { planCode: "foundation", couponCode: "OLD5" }))).toBe(
        "PB422",
      );
      // A coupon the studio adds and leaves available works.
      await s.admin(
        "INSERT INTO coupons (code, name, percent_off, applies_to) VALUES ('FRIEND5', 'Friend', 5, 'plans')",
      );
      expect(code(await start(s, org, { planCode: "foundation", couponCode: "FRIEND5" }))).toBe(
        "ok",
      );
    });
  });

  it("an existing subscription can't take on the retired coupon", async () => {
    await scenario(async (s) => {
      const id = await live(s, B);
      expect(
        code(
          await s.as({ user: P.studio, org: B }, "SELECT app.update_subscription($1, $2)", [
            id,
            JSON.stringify({ couponCode: "NONPROFIT10" }),
          ]),
        ),
      ).toBe("PB422");
    });
  });

  it("Launch is $397 on a 12-month agreement only, with the 3-page website at $1,500", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      for (const term of ["6_month", "month_to_month", "3_month_min"]) {
        const r = await start(s, org, { planCode: "launch", term });
        expect([code(r), message(r)]).toEqual(["PB422", "term_not_offered"]);
      }
      const id = first<{ id: string }>(
        await start(s, org, { planCode: "launch", term: "12_month" }),
      ).id;
      const [row] = await s.admin<Row>(
        "SELECT list_price_cents, website_value_cents, setup_fee_cents FROM subscriptions WHERE id = $1",
        [id],
      );
      expect(row).toEqual({
        list_price_cents: 39_700,
        website_value_cents: 150_000,
        setup_fee_cents: 0,
      });
    });
  });

  it("the start options: 12 months with no fee, $500 setup on 6 months, website upfront month to month", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      const terms: [string, Row][] = [
        [
          "12_month",
          { setup_fee_cents: 0, website_value_cents: 600_000, website_paid_upfront: false },
        ],
        [
          "6_month",
          { setup_fee_cents: 50_000, website_value_cents: 600_000, website_paid_upfront: false },
        ],
        [
          "month_to_month",
          { setup_fee_cents: 0, website_value_cents: 600_000, website_paid_upfront: true },
        ],
      ];
      for (const [term, want] of terms) {
        const id = first<{ id: string }>(await start(s, org, { planCode: "managed", term })).id;
        const [row] = await s.admin<Row>(
          "SELECT setup_fee_cents, website_value_cents, website_paid_upfront, list_price_cents FROM subscriptions WHERE id = $1",
          [id],
        );
        expect(row).toEqual({ ...want, list_price_cents: 179_700 });
        await s.admin("UPDATE subscriptions SET status = 'ended', ended_at = now() WHERE id = $1", [
          id,
        ]);
      }
    });
  });

  it("Partner needs a quoted price at or above the studio's floor", async () => {
    await scenario(async (s) => {
      const org = await freeMagnolia(s);
      const none = await start(s, org, { planCode: "partner" });
      expect([code(none), message(none)]).toEqual(["PB422", "quote_price_required"]);
      const low = await start(s, org, { planCode: "partner", listPriceCents: 300_000 });
      expect([code(low), message(low)]).toEqual(["PB422", "below_quote_floor"]);
      const id = first<{ id: string }>(
        await start(s, org, { planCode: "partner", listPriceCents: 425_000 }),
      ).id;
      // Moving to Partner later also needs a quote.
      const growth = await live(s, A);
      expect(
        code(
          await s.as(studioA, "SELECT app.update_subscription($1, $2)", [
            growth,
            JSON.stringify({ planCode: "partner" }),
          ]),
        ),
      ).toBe("PB422");
      expect(
        (await s.admin<Row>("SELECT list_price_cents FROM subscriptions WHERE id = $1", [id]))[0],
      ).toEqual({
        list_price_cents: 425_000,
      });
    });
  });
});

describe("assistants and plan inclusions", () => {
  it("are priced as approved, monthly only, with the approved allowances", async () => {
    await scenario(async (s) => {
      const a = await s.admin<Row>(
        "SELECT code, billing, price_cents, annual_discount, allowances FROM products WHERE kind = 'digital_assistant' ORDER BY code",
      );
      expect(a.map((p) => [p.code, p.billing, p.price_cents, p.annual_discount])).toEqual([
        ["dea", "monthly", 19_900, false],
        ["dva", "monthly", 9_900, false],
      ]);
      expect(a[1]!.allowances).toEqual({
        ai_requests: 300,
        document_generations: 75,
        document_analyses: 50,
        meeting_summaries: 30,
        workflow_executions: 100,
        transcription_minutes: 900,
        max_meeting_minutes: 90,
        max_generated_pages: 15,
        max_analyzed_pages: 50,
      });
      expect(a[0]!.allowances).toEqual({
        ai_requests: 750,
        document_generations: 200,
        document_analyses: 150,
        meeting_summaries: 75,
        workflow_executions: 300,
        transcription_minutes: 3000,
        max_meeting_minutes: 120,
        max_generated_pages: 30,
        max_analyzed_pages: 100,
      });
      // No product can carry an annual discount.
      expect(
        code(
          await s.as(
            { user: P.studio, org: null },
            "UPDATE products SET price_cents = 1 WHERE code = 'dva'",
          ),
        ),
      ).toBe("ok");
      expect(
        (await s.admin("SELECT count(*)::int AS n FROM products WHERE annual_discount"))[0],
      ).toEqual({ n: 0 });
    });
  });

  it("Foundation includes the DVA and offers the DEA for $100 more; Growth and up include the DEA", async () => {
    await scenario(async (s) => {
      expect(
        await s.admin(
          "SELECT plan_code, product_code, rule, price_cents FROM plan_products ORDER BY plan_code, product_code",
        ),
      ).toEqual([
        { plan_code: "foundation", product_code: "dea", rule: "upgrade", price_cents: 10_000 },
        { plan_code: "foundation", product_code: "dva", rule: "included", price_cents: 0 },
        { plan_code: "growth", product_code: "dea", rule: "included", price_cents: 0 },
        { plan_code: "managed", product_code: "dea", rule: "included", price_cents: 0 },
        { plan_code: "partner", product_code: "dea", rule: "included", price_cents: 0 },
      ]);
      // Foundation (Bayou): the upgrade is $100.
      const up = first<{ id: string }>(await propose(s, BAYOU, { productCode: "dea" })).id;
      expect(await product(s, up)).toMatchObject({
        source: "upgrade",
        price_cents: 10_000,
        status: "proposed",
      });
      // Growth (Northside) already has the DEA; its allowances can be customized at no charge.
      const r = await propose(s, A, { productCode: "dea" });
      expect([code(r), message(r)]).toEqual(["PB409", "already_included"]);
      const custom = first<{ id: string }>(
        await propose(s, A, { productCode: "dea", allowances: { ai_requests: 1000 } }),
      ).id;
      expect(await product(s, custom)).toMatchObject({ source: "included_custom", price_cents: 0 });
      expect((await product(s, custom)).allowances).toMatchObject({
        ai_requests: 1000,
        meeting_summaries: 75,
      });
      expect(code(await propose(s, A, { productCode: "dea", allowances: { made_up: 1 } }))).toBe(
        "PB422",
      );
    });
  });

  it("Launch can add either assistant at its own price", async () => {
    await scenario(async (s) => {
      await s.admin("UPDATE organizations SET plan_code = 'launch' WHERE slug = $1", [MAG]);
      const dva = first<{ id: string }>(await propose(s, MAG, { productCode: "dva" })).id;
      const dea = first<{ id: string }>(await propose(s, MAG, { productCode: "dea" })).id;
      expect(await product(s, dva)).toMatchObject({ source: "purchase", price_cents: 9_900 });
      expect(await product(s, dea)).toMatchObject({ source: "purchase", price_cents: 19_900 });
    });
  });

  it("a monthly assistant starts on approval and is billed monthly, with no annual discount", async () => {
    await scenario(async (s) => {
      const id = first<{ id: string }>(await propose(s, BAYOU, { productCode: "dea" })).id;
      expect(
        first(await s.as(olu, "SELECT app.answer_product($1, true, '') AS r", [id])),
      ).toMatchObject({
        r: { status: "active" },
      });
      first(await s.as(worker, "SELECT app.run_billing() AS r"));
      const [inv] = await s.admin<{ id: string; kind: string; total_cents: number }>(
        `SELECT b.id, b.kind, b.total_cents FROM billing_invoices b JOIN billing_invoice_lines l ON l.invoice_id = b.id
         WHERE b.org_id = $1 AND l.description LIKE 'Digital Executive Assistant (plan upgrade)%'`,
        [await s.orgId(BAYOU)],
      );
      expect(inv).toMatchObject({ kind: "addon", total_cents: 10_000 });
      // A second run doesn't bill the same month again.
      first(await s.as(worker, "SELECT app.run_billing() AS r"));
      expect(
        await s.admin(
          `SELECT count(*)::int AS n FROM billing_invoice_lines WHERE description LIKE 'Digital Executive Assistant%'
           AND org_id = $1`,
          [await s.orgId(BAYOU)],
        ),
      ).toEqual([{ n: 1 }]);
    });
  });
});

describe("Virtual and Executive Assistant hours", () => {
  it("start with a 5, 10 or 20-hour block at $35 or $50 an hour", async () => {
    await scenario(async (s) => {
      const r = await propose(s, MAG, { productCode: "ea_hours", hours: 3 });
      expect([code(r), message(r)]).toEqual(["PB422", "block_required"]);
      const prices: [string, number, number][] = [
        ["va_hours", 5, 17_500],
        ["va_hours", 10, 35_000],
        ["va_hours", 20, 70_000],
        ["ea_hours", 5, 25_000],
        ["ea_hours", 10, 50_000],
        ["ea_hours", 20, 100_000],
      ];
      for (const [productCode, hours, cents] of prices) {
        const id = first<{ id: string }>(await propose(s, MAG, { productCode, hours })).id;
        expect(await product(s, id)).toMatchObject({ price_cents: cents, minutes: hours * 60 });
      }
    });
  });

  it("after a block, single hours or another whole block can be bought", async () => {
    await scenario(async (s) => {
      // Bayou already bought a 10-hour VA block.
      const one = first<{ id: string }>(
        await propose(s, BAYOU, { productCode: "va_hours", hours: 1 }),
      ).id;
      expect(await product(s, one)).toMatchObject({
        price_cents: 3_500,
        minutes: 60,
        hourly_rate_cents: 3_500,
      });
      const again = first<{ id: string }>(
        await propose(s, BAYOU, { productCode: "va_hours", hours: 10 }),
      ).id;
      expect(await product(s, again)).toMatchObject({ price_cents: 35_000 });
      // But not EA single hours: Bayou has no EA block.
      expect(code(await propose(s, BAYOU, { productCode: "ea_hours", hours: 1 }))).toBe("PB422");
    });
  });

  it("are prepaid: approval issues an invoice and the hours open once it's paid", async () => {
    await scenario(async (s) => {
      const id = first<{ id: string }>(
        await propose(s, MAG, { productCode: "ea_hours", hours: 5 }),
      ).id;
      const nia = { user: "nia.owner@magnolianotary.example.com", org: MAG };
      const answered = first<{ r: Row }>(
        await s.as(nia, "SELECT app.answer_product($1, true, '') AS r", [id]),
      ).r;
      expect(answered.status).toBe("approved");
      const invoice = String(answered.invoiceId);
      expect(await invoiceLines(s, invoice)).toEqual([
        {
          description: "Executive Assistant hours, prepaid (5 hours at $50.00 an hour)",
          quantity: 5,
          unit_cents: 5_000,
          amount_cents: 25_000,
        },
      ]);
      // No hours until paid.
      const log = async () =>
        s.as(
          studioMag,
          "SELECT app.log_product_time($1, 'ea_hours', NULL, 30, app.today(), 'Calendar triage') AS r",
          [await s.orgId(MAG)],
        );
      expect(code(await log())).toBe("PB409");
      first(
        await s.as(studioMag, "SELECT app.mark_billing_invoice_paid($1, app.today(), 'check')", [
          invoice,
        ]),
      );
      expect(await product(s, id)).toMatchObject({ status: "active" });
      expect(code(await log())).toBe("ok");
    });
  });

  it("are tracked apart from plan hours, can't go below zero, and alert at 75, 90 and 100%", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(BAYOU);
      const plan = async () =>
        first<{ r: Row }>(await s.as(olu, "SELECT app.studio_time_summary($1) AS r", [org])).r;
      const before = await plan();
      const log = (minutes: number) =>
        s.as(
          studioBayou,
          "SELECT app.log_product_time($1, 'va_hours', NULL, $2, app.today(), 'Inbox work') AS r",
          [org, minutes],
        );
      // 600 bought, 210 used. 240 more makes 450 (75%).
      expect(first<{ r: Row }>(await log(240)).r).toMatchObject({
        category: "product",
        remainingMinutes: 150,
      });
      expect(await plan()).toEqual(before);
      const alerts = async () =>
        (
          await s.admin<{ p: number }>(
            "SELECT (payload ->> 'percent')::int AS p FROM jobs WHERE kind = 'hours.alert' AND org_id = $1 ORDER BY 1",
            [org],
          )
        ).map((r) => r.p);
      expect(await alerts()).toEqual([75]);
      // More than is left: refused, and nothing is taken.
      const r = await log(151);
      expect([code(r), message(r)]).toEqual(["PB409", "hours_exhausted"]);
      expect(await alerts()).toEqual([75]);
      first(await log(150));
      expect(await alerts()).toEqual([75, 90, 100]);
      const hours = first<{ r: Row[] }>(
        await s.as(olu, "SELECT app.product_hours($1, app.today()) AS r", [org]),
      ).r;
      expect(hours).toEqual([
        expect.objectContaining({
          kind: "block",
          productCode: "va_hours",
          purchasedMinutes: 600,
          usedMinutes: 600,
        }),
      ]);
      // Buying more opens more hours; the oldest block is used first.
      const more = first<{ id: string }>(
        await propose(s, BAYOU, { productCode: "va_hours", hours: 2 }),
      ).id;
      first(await s.as(olu, "SELECT app.answer_product($1, true, '') AS r", [more]));
      const inv = String((await product(s, more)).invoice_id);
      first(
        await s.as(studioBayou, "SELECT app.mark_billing_invoice_paid($1, app.today(), '')", [inv]),
      );
      expect(first<{ r: Row }>(await log(60)).r).toMatchObject({ remainingMinutes: 60 });
    });
  });

  it("only the studio logs product time", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(BAYOU);
      expect(
        code(
          await s.as(
            olu,
            "SELECT app.log_product_time($1, 'va_hours', NULL, 10, app.today(), 'x')",
            [org],
          ),
        ),
      ).toBe("PB403");
    });
  });
});

describe("retainers", () => {
  it("are priced as approved", async () => {
    await scenario(async (s) => {
      expect(
        await s.admin(
          "SELECT code, price_cents, included_minutes, overage_cents_per_hour FROM products WHERE kind = 'retainer' ORDER BY sort_order",
        ),
      ).toEqual([
        {
          code: "studio_on_call",
          price_cents: 125_000,
          included_minutes: 600,
          overage_cents_per_hour: 12_500,
        },
        {
          code: "studio_plus",
          price_cents: 250_000,
          included_minutes: 1_200,
          overage_cents_per_hour: 12_500,
        },
        {
          code: "fractional_strategist",
          price_cents: 300_000,
          included_minutes: null,
          overage_cents_per_hour: null,
        },
      ]);
    });
  });

  it("include hours each month that don't roll over; more needs the client's written approval at $125", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const id = first<{ id: string }>(
        await propose(s, A, {
          productCode: "studio_on_call",
          writtenApproval: "Signed retainer agreement, Olivia Owner",
        }),
      ).id;
      expect(await product(s, id)).toMatchObject({
        status: "active",
        approval_kind: "written",
        minutes: 600,
      });
      await s.admin("UPDATE organization_products SET starts_on = app.today() - 40 WHERE id = $1", [
        id,
      ]);
      const log = (minutes: number, request: string | null = null, daysAgo = 0) =>
        s.as(
          studioA,
          "SELECT app.log_product_time($1, 'studio_on_call', $2, $3, app.today() - $4::int, 'Menu redesign') AS r",
          [org, request, minutes, daysAgo],
        );
      // Last month: 500 of 600 used. They don't carry over.
      first(await log(500, null, 20));
      expect(first<{ r: Row }>(await log(600)).r).toMatchObject({
        allowanceMinutes: 600,
        overageMinutes: 0,
      });
      const over = await log(30);
      expect([code(over), message(over)]).toEqual(["PB409", "overage_not_approved"]);
      // A request scoped against the retainer, approved in writing by the owner.
      const [req] = await s.admin<{ id: string }>(
        `INSERT INTO service_requests (org_id, title, details, requested_by)
         VALUES ($1, 'Extra flyer set', 'Two more flyers', $2) RETURNING id`,
        [org, await s.userId(P.owner)],
      );
      const scoped = first<{ r: Row }>(
        await s.as(studioA, "SELECT app.scope_product_request($1, 'studio_on_call', 60, '') AS r", [
          req!.id,
        ]),
      ).r;
      expect(scoped).toMatchObject({ status: "awaiting_approval", overageMinutes: 60 });
      expect(
        await s.admin("SELECT overage_rate_cents_per_hour FROM service_requests WHERE id = $1", [
          req!.id,
        ]),
      ).toEqual([{ overage_rate_cents_per_hour: 12_500 }]);
      first(await s.as(owner, "SELECT app.approve_service_request($1, 'Olivia Owner')", [req!.id]));
      expect(first<{ r: Row }>(await log(60, req!.id)).r).toMatchObject({
        allowanceMinutes: 0,
        overageMinutes: 60,
      });
      expect(code(await log(1, req!.id))).toBe("PB409");
      // That approval can't be spent on plan time.
      expect(
        code(
          await s.as(
            studioA,
            "SELECT app.log_studio_time($1, $2, 10, (now() AT TIME ZONE 'America/Chicago')::date, 'x')",
            [org, req!.id],
          ),
        ),
      ).toBe("PB409");
      // Plan hours are untouched.
      const plan = first<{ r: Row }>(
        await s.as(owner, "SELECT app.studio_time_summary($1) AS r", [org]),
      ).r;
      const [planUsed] = await s.admin<{ n: number }>(
        "SELECT coalesce(sum(allowance_minutes), 0)::int AS n FROM studio_time_entries WHERE org_id = $1 AND category = 'plan' AND voided_at IS NULL AND period_start = $2::date",
        [org, plan.periodStart],
      );
      expect(plan.usedMinutes).toBe(planUsed!.n);
    });
  });
});

describe("creative extras, usage packages and tool add-ons", () => {
  it("creative extras are priced within the approved ranges", async () => {
    await scenario(async (s) => {
      expect(
        await s.admin(
          "SELECT code, billing, price_cents, price_min_cents, price_max_cents, price_is_quote FROM products WHERE kind = 'creative_extra' ORDER BY sort_order",
        ),
      ).toEqual([
        {
          code: "graphics_4",
          billing: "one_time",
          price_cents: null,
          price_min_cents: 10_000,
          price_max_cents: 17_500,
          price_is_quote: false,
        },
        {
          code: "graphics_8",
          billing: "one_time",
          price_cents: null,
          price_min_cents: 18_000,
          price_max_cents: 32_500,
          price_is_quote: false,
        },
        {
          code: "graphics_12",
          billing: "one_time",
          price_cents: null,
          price_min_cents: 25_000,
          price_max_cents: 45_000,
          price_is_quote: false,
        },
        {
          code: "email_campaign",
          billing: "one_time",
          price_cents: null,
          price_min_cents: 7_500,
          price_max_cents: 12_500,
          price_is_quote: false,
        },
        {
          code: "website_page",
          billing: "one_time",
          price_cents: null,
          price_min_cents: 25_000,
          price_max_cents: 35_000,
          price_is_quote: false,
        },
        {
          code: "landing_page",
          billing: "one_time",
          price_cents: null,
          price_min_cents: 55_000,
          price_max_cents: null,
          price_is_quote: false,
        },
        {
          code: "content_scheduling",
          billing: "monthly",
          price_cents: 9_900,
          price_min_cents: null,
          price_max_cents: null,
          price_is_quote: false,
        },
        {
          code: "strategy_session",
          billing: "one_time",
          price_cents: 12_500,
          price_min_cents: null,
          price_max_cents: null,
          price_is_quote: false,
        },
        {
          code: "branding_print",
          billing: "one_time",
          price_cents: null,
          price_min_cents: null,
          price_max_cents: null,
          price_is_quote: true,
        },
      ]);
      for (const [productCode, priceCents, want] of [
        ["graphics_4", 9_999, "PB422"],
        ["graphics_4", 17_501, "PB422"],
        ["graphics_4", 15_000, "ok"],
        ["landing_page", 54_999, "PB422"],
        ["landing_page", 120_000, "ok"],
        ["branding_print", undefined, "PB422"],
        ["branding_print", 80_000, "ok"],
      ] as const) {
        expect(
          code(await propose(s, A, { productCode, priceCents })),
          `${productCode} ${priceCents}`,
        ).toBe(want);
      }
      // A fixed price ignores what is sent.
      const session = first<{ id: string }>(
        await propose(s, A, { productCode: "strategy_session", priceCents: 1 }),
      ).id;
      expect(await product(s, session)).toMatchObject({ price_cents: 12_500 });
    });
  });

  it("a one-time extra is invoiced on approval", async () => {
    await scenario(async (s) => {
      const [pending] = await s.admin<{ id: string }>(
        "SELECT id FROM organization_products WHERE product_code = 'graphics_4' AND org_id = $1",
        [await s.orgId(BAYOU)],
      );
      const r = first<{ r: Row }>(
        await s.as(olu, "SELECT app.answer_product($1, true, '') AS r", [pending!.id]),
      ).r;
      expect(await invoiceLines(s, String(r.invoiceId))).toEqual([
        {
          description: "4 additional branded graphics with captions",
          quantity: 1,
          unit_cents: 15_000,
          amount_cents: 15_000,
        },
      ]);
    });
  });

  it("usage packages are prepaid at the approved prices", async () => {
    await scenario(async (s) => {
      expect(
        await s.admin(
          "SELECT code, price_cents, usage_category, usage_quantity FROM products WHERE kind = 'usage_package' ORDER BY sort_order",
        ),
      ).toEqual([
        {
          code: "ai_requests_100",
          price_cents: 1_500,
          usage_category: "ai_requests",
          usage_quantity: 100,
        },
        {
          code: "ai_requests_250",
          price_cents: 3_000,
          usage_category: "ai_requests",
          usage_quantity: 250,
        },
        {
          code: "ai_requests_500",
          price_cents: 5_500,
          usage_category: "ai_requests",
          usage_quantity: 500,
        },
        {
          code: "document_generations_25",
          price_cents: 1_500,
          usage_category: "document_generations",
          usage_quantity: 25,
        },
        {
          code: "document_analyses_25",
          price_cents: 2_000,
          usage_category: "document_analyses",
          usage_quantity: 25,
        },
        {
          code: "meeting_summaries_10",
          price_cents: 1_500,
          usage_category: "meeting_summaries",
          usage_quantity: 10,
        },
        {
          code: "transcription_minutes_300",
          price_cents: 1_500,
          usage_category: "transcription_minutes",
          usage_quantity: 300,
        },
        {
          code: "workflow_executions_100",
          price_cents: 1_500,
          usage_category: "workflow_executions",
          usage_quantity: 100,
        },
      ]);
      const id = first<{ id: string }>(
        await propose(s, BAYOU, { productCode: "ai_requests_250", quantity: 2 }),
      ).id;
      const r = first<{ r: Row }>(
        await s.as(olu, "SELECT app.answer_product($1, true, '') AS r", [id]),
      ).r;
      expect(r.status).toBe("approved");
      expect(await invoiceLines(s, String(r.invoiceId))).toEqual([
        {
          description: "250 AI requests, prepaid",
          quantity: 2,
          unit_cents: 3_000,
          amount_cents: 6_000,
        },
      ]);
    });
  });

  it("tool add-ons are per-organization prices with $250 and $99 minimums", async () => {
    await scenario(async (s) => {
      expect(code(await propose(s, BAYOU, { productCode: "tool_credit_tracker" }))).toBe("PB422");
      for (const [priceCents, setupCents] of [
        [9_899, 25_000],
        [9_900, 24_999],
      ]) {
        const r = await propose(s, BAYOU, {
          productCode: "tool_credit_tracker",
          priceCents,
          setupCents,
        });
        expect([code(r), message(r)]).toEqual(["PB422", "below_minimum"]);
      }
      const org = await s.orgId(BAYOU);
      const has = async () =>
        (
          await s.admin<{ on: boolean }>("SELECT app.has_module($1, 'credit_tracker') AS on", [org])
        )[0]!.on;
      expect(await has()).toBe(false);
      const id = first<{ id: string }>(
        await propose(s, BAYOU, {
          productCode: "tool_credit_tracker",
          priceCents: 14_900,
          setupCents: 40_000,
        }),
      ).id;
      first(await s.as(olu, "SELECT app.answer_product($1, true, '') AS r", [id]));
      expect(await has()).toBe(true);
      expect(first(await s.as(olu, "SELECT app.product_modules($1) AS m", [org]))).toEqual({
        m: ["credit_tracker"],
      });
      const p = await product(s, id);
      expect(p).toMatchObject({ status: "active", price_cents: 14_900, setup_cents: 40_000 });
      expect(await invoiceLines(s, String(p.setup_invoice_id))).toEqual([
        expect.objectContaining({
          description: "Business credit-readiness tracker, implementation",
          amount_cents: 40_000,
        }),
      ]);
      first(await s.as(worker, "SELECT app.run_billing() AS r"));
      expect(
        await s.admin(
          "SELECT amount_cents FROM billing_invoice_lines WHERE org_id = $1 AND description LIKE 'Business credit-readiness tracker, %' AND description NOT LIKE '%implementation'",
          [org],
        ),
      ).toEqual([{ amount_cents: 14_900 }]);
      // Ending it turns the module off.
      first(
        await s.as(studioBayou, "SELECT app.end_product($1, app.today(), 'No longer needed')", [
          id,
        ]),
      );
      expect(await has()).toBe(false);
    });
  });

  it("tool add-ons for features not built yet can't be sold", async () => {
    await scenario(async (s) => {
      expect(
        (
          await s.admin<{ code: string }>(
            "SELECT code FROM products WHERE NOT available ORDER BY code",
          )
        ).map((r) => r.code),
      ).toEqual([
        "tool_documents",
        "tool_memberships",
        "tool_projects",
        "tool_referrals",
        "tool_sop_library",
      ]);
      const r = await propose(s, A, {
        productCode: "tool_projects",
        priceCents: 9_900,
        setupCents: 25_000,
      });
      expect([code(r), message(r)]).toEqual(["PB422", "product_not_available"]);
    });
  });
});

describe("who sees and decides", () => {
  it("only the client's owner approves or declines, and only once", async () => {
    await scenario(async (s) => {
      const [pending] = await s.admin<{ id: string }>(
        "SELECT id FROM organization_products WHERE product_code = 'dea' AND org_id = $1",
        [await s.orgId(BAYOU)],
      );
      const id = pending!.id;
      expect(code(await s.as(studioBayou, "SELECT app.answer_product($1, true, '')", [id]))).toBe(
        "PB403",
      );
      expect(code(await s.as(owner, "SELECT app.answer_product($1, true, '')", [id]))).toBe(
        "PB404",
      );
      expect(
        code(await s.as({ user: OLU, org: A }, "SELECT app.answer_product($1, true, '')", [id])),
      ).toBe("PB404");
      first(await s.as(olu, "SELECT app.answer_product($1, false, 'Not this year')", [id]));
      expect(await product(s, id)).toMatchObject({
        status: "declined",
        ended_reason: "Not this year",
      });
      expect(code(await s.as(olu, "SELECT app.answer_product($1, true, '')", [id]))).toBe("PB409");
      const audit = await s.admin<{ action: string }>(
        "SELECT action FROM audit_log WHERE target_id = $1 ORDER BY id",
        [id],
      );
      expect(audit.map((a) => a.action)).toEqual(["product.declined"]);
    });
  });

  it("owners and the studio see an organization's products; managers, staff and other orgs don't", async () => {
    await scenario(async (s) => {
      const see = async (who: { user: string | null; org: string | null }) =>
        rows(await s.as(who, "SELECT id FROM organization_products")).length;
      expect(await see(olu)).toBe(3);
      expect(await see(studioBayou)).toBe(3);
      expect(await see({ user: P.owner, org: BAYOU })).toBe(0);
      expect(await see(owner)).toBe(0);
      expect(await see(manager)).toBe(0);
      expect(await see({ user: null, org: BAYOU })).toBe(0);
      // Nobody writes them directly.
      expect(code(await s.as(olu, "UPDATE organization_products SET price_cents = 0"))).toBe(
        "42501",
      );
      expect(
        code(await s.as(studioBayou, "UPDATE organization_products SET price_cents = 0")),
      ).toBe("42501");
    });
  });

  it("only the studio proposes products", async () => {
    await scenario(async (s) => {
      expect(
        code(
          await s.as(olu, "SELECT app.propose_product($1, $2)", [
            await s.orgId(BAYOU),
            JSON.stringify({ productCode: "dva" }),
          ]),
        ),
      ).toBe("PB403");
    });
  });

  it("wages and the Partner floor are for studio admins only", async () => {
    await scenario(async (s) => {
      for (const who of [
        owner,
        manager,
        staff,
        olu,
        { user: P.otherOwner, org: B },
        { user: null, org: A },
      ]) {
        expect(rows(await s.as(who, "SELECT * FROM studio_internal_rates"))).toEqual([]);
      }
      expect(
        rows(
          await s.as(
            { user: P.studio, org: null },
            "SELECT code, cents, overhead_percent::float AS o FROM studio_internal_rates ORDER BY code",
          ),
        ),
      ).toEqual([
        { code: "ea_wage", cents: 3_000, o: 20 },
        { code: "partner_quote_floor", cents: 350_000, o: 0 },
        { code: "va_wage", cents: 2_000, o: 20 },
      ]);
      // The client can't change them either.
      await s.as(olu, "UPDATE studio_internal_rates SET cents = 1");
      expect(
        await s.admin("SELECT cents FROM studio_internal_rates WHERE code = 'va_wage'"),
      ).toEqual([{ cents: 2_000 }]);
    });
  });

  it("no client-facing function returns wages or the quote floor", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(BAYOU);
      const out = JSON.stringify([
        rows(await s.as(olu, "SELECT app.product_hours($1, app.today()) AS r", [org])),
        rows(await s.as(olu, "SELECT app.studio_time_summary($1) AS r", [org])),
        rows(
          await s.as(olu, "SELECT app.subscription_price($1, app.today()) AS r", [
            await live(s, BAYOU),
          ]),
        ),
        rows(await s.as(olu, "SELECT * FROM products")),
        rows(await s.as(olu, "SELECT * FROM plans")),
        rows(await s.as(olu, "SELECT * FROM organization_products")),
      ]);
      expect(out).not.toMatch(/wage|quote_floor|350000/);
      expect(out).not.toMatch(/"cents":2000|"cents":3000/);
    });
  });
});
