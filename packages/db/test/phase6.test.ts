/**
 * Phase 6 permission rules: money. Proof & Batter's billing is the studio's to
 * change and the owner's to see; plan changes switch modules; cancellation
 * balances, founding rates, coupons and annual billing follow the price rules;
 * every Proof & Batter invoice keeps a payment record. Client invoices are for
 * owners and managers, and customers see their own in the portal. Gifts are for
 * nonprofits; donors see their own. Only the processor's signed webhook (the
 * worker) marks anything paid.
 * Seed: Northside on Growth, 12 months, founding rate $597 with NONPROFIT10,
 * three months billed (two paid); Crumb & Copper on Growth, 6 months, two
 * extra users; both have an active payment account on the memory processor.
 * Crumb & Copper has INV-0001 (paid), INV-0002 (sent) and EST-0001 (sent) for
 * Cam. Northside has six gifts, one of them Maria's.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

type Row = Record<string, unknown>;
type Out = Awaited<ReturnType<Scenario["as"]>>;
const rows = <T = Row>(o: Out) => (o.ok ? (o.rows as T[]) : []);
const first = <T = Row>(o: Out): T => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as T;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);

const CAM = "cam.customer@crumbandcopper.example.com";
const MILO = "milo.manager@crumbandcopper.example.com";
const SKY = "sky.staff@crumbandcopper.example.com";
const owner = { user: P.owner, org: A };
const manager = { user: P.manager, org: A };
const staff = { user: P.staff, org: A };
const studio = { user: P.studio, org: A };
const worker = { user: null, worker: true };
const bea = { user: P.otherOwner, org: B };
const milo = { user: MILO, org: B };
const cam = { user: CAM, org: B };

const sub = async (s: Scenario, slug: string) =>
  (
    await s.admin<{ id: string }>(
      `SELECT x.id FROM subscriptions x JOIN organizations o ON o.id = x.org_id
       WHERE o.slug = $1 AND x.status IN ('active', 'cancelled')`,
      [slug],
    )
  )[0]!.id;
const hasModule = async (s: Scenario, slug: string, key: string) =>
  (
    await s.admin<{ on: boolean }>("SELECT app.has_module($1, $2) AS on", [
      await s.orgId(slug),
      key,
    ])
  )[0]!.on;
const invoiceBy = async (s: Scenario, number: string) =>
  (
    await s.admin<{ id: string; total_cents: number }>(
      `SELECT i.id, i.total_cents FROM invoices i JOIN organizations o ON o.id = i.org_id
       WHERE o.slug = $1 AND i.number = $2`,
      [B, number],
    )
  )[0]!;
/**
 * A seeded Proof & Batter invoice by its sequence number ("0003" for PB-YYYY-0003). Numbers
 * carry the year the seed's billing run issued them in, so the year is not fixed; the sequence
 * never restarts, so the sequence alone names one invoice.
 */
const billingBy = async (s: Scenario, seq: string) => {
  const found = await s.admin<{ id: string; total_cents: number; due_on: string }>(
    `SELECT id, total_cents, to_char(due_on, 'YYYY-MM-DD') AS due_on FROM billing_invoices
     WHERE number ~ ('^PB-[0-9]{4}-' || $1 || '$')`,
    [seq],
  );
  expect(found).toHaveLength(1);
  return found[0]!;
};
const camContact = async (s: Scenario) =>
  (
    await s.admin<{ id: string }>(
      "SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id WHERE o.slug = $1 AND c.email = $2",
      [B, CAM],
    )
  )[0]!.id;
/** A draft invoice for Cam with the given lines, made by Milo. */
const draft = async (s: Scenario, lines: [string, number, number][], extra = {}) => {
  const org = await s.orgId(B);
  const inv = first<{ id: string }>(
    await s.as(
      milo,
      `INSERT INTO invoices (org_id, contact_id, title, created_by, discount_percent)
       VALUES ($1, $2, 'Catering', $3, $4) RETURNING id`,
      [
        org,
        await camContact(s),
        await s.userId(MILO),
        (extra as { discount?: number }).discount ?? 0,
      ],
    ),
  ).id;
  let pos = 0;
  for (const [d, q, u] of lines) {
    pos += 1;
    first(
      await s.as(
        milo,
        `INSERT INTO invoice_lines (org_id, invoice_id, position, description, quantity, unit_cents)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
        [org, inv, pos, d, q, u],
      ),
    );
  }
  return inv;
};

describe("who sees Proof & Batter billing", () => {
  const billing = ["subscriptions", "billing_invoices", "billing_invoice_lines", "payment_records"];

  it("the owner and the studio see it; managers, staff, members and others do not", async () => {
    await scenario(async (s) => {
      for (const who of [owner, studio]) {
        expect(rows(await s.as(who, "SELECT id FROM subscriptions")).length).toBe(1);
        expect(rows(await s.as(who, "SELECT id FROM billing_invoices")).length).toBe(3);
        expect(rows(await s.as(who, "SELECT id FROM payment_records")).length).toBe(3);
      }
      for (const who of [
        manager,
        staff,
        { user: P.volunteer, org: A },
        { user: P.member, org: A },
        { user: P.otherOwner, org: A },
        { user: P.outsider, org: A },
        { user: P.studio, org: null },
        { user: null, org: A },
      ]) {
        for (const t of billing) expect(rows(await s.as(who, `SELECT * FROM ${t}`))).toEqual([]);
      }
      // Bea sees only Crumb & Copper's.
      const theirs = rows<{ org_id: string }>(
        await s.as(bea, "SELECT org_id FROM billing_invoices"),
      );
      expect(theirs.length).toBe(2);
      expect(theirs.every((r) => r.org_id === theirs[0]!.org_id)).toBe(true);
    });
  });

  it("nobody writes billing tables directly, not even the studio", async () => {
    await scenario(async (s) => {
      const id = await sub(s, A);
      for (const who of [owner, studio]) {
        expect(
          code(
            await s.as(who, "UPDATE subscriptions SET list_price_cents = 1 WHERE id = $1", [id]),
          ),
        ).toBe("42501");
        expect(
          code(await s.as(who, "UPDATE billing_invoices SET status = 'paid', paid_on = now()")),
        ).toBe("42501");
        expect(code(await s.as(who, "DELETE FROM payment_records"))).toBe("42501");
      }
    });
  });

  it("only studio admins see and change coupons", async () => {
    await scenario(async (s) => {
      expect(rows(await s.as(studio, "SELECT code FROM coupons"))).toEqual([
        { code: "NONPROFIT10" },
      ]);
      expect(rows(await s.as(owner, "SELECT code FROM coupons"))).toEqual([]);
      expect(
        code(
          await s.as(
            owner,
            "INSERT INTO coupons (code, name, percent_off) VALUES ('FREE', 'Free', 100)",
          ),
        ),
      ).toBe("42501");
    });
  });
});

describe("plan changes switch modules", () => {
  it("moving Northside from Growth to Foundation turns Growth modules off, and back on", async () => {
    await scenario(async (s) => {
      const id = await sub(s, A);
      expect(await hasModule(s, A, "proof_room_vault")).toBe(true);
      first(
        await s.as(studio, "SELECT app.update_subscription($1, $2)", [
          id,
          JSON.stringify({ planCode: "foundation" }),
        ]),
      );
      expect(await hasModule(s, A, "proof_room_vault")).toBe(false);
      expect(await hasModule(s, A, "crm")).toBe(true);
      const [after] = await s.admin<{ plan_code: string; list_price_cents: number }>(
        "SELECT plan_code, list_price_cents FROM subscriptions WHERE id = $1",
        [id],
      );
      // The new plan is billed at its own price; the founding rate stays as it was.
      // Foundation's price since 2026-12-27 (was $397).
      expect(after).toEqual({ plan_code: "foundation", list_price_cents: 69_700 });
      const audit = await s.admin<{ action: string; metadata: { plan: string[] } }>(
        "SELECT action, metadata FROM audit_log WHERE target_id = $1 ORDER BY created_at DESC LIMIT 1",
        [id],
      );
      expect(audit[0]).toEqual({
        action: "subscription.plan_changed",
        metadata: { plan: ["growth", "foundation"] },
      });
      first(
        await s.as(studio, "SELECT app.update_subscription($1, $2)", [
          id,
          JSON.stringify({ planCode: "managed" }),
        ]),
      );
      expect(await hasModule(s, A, "grant_responses")).toBe(true);
    });
  });

  it("only a studio admin, in the organization's context, changes a plan", async () => {
    await scenario(async (s) => {
      const id = await sub(s, A);
      const body = JSON.stringify({ planCode: "partner" });
      for (const who of [
        owner,
        manager,
        { user: P.studio, org: B },
        { user: P.studio, org: null },
      ]) {
        expect(code(await s.as(who, "SELECT app.update_subscription($1, $2)", [id, body]))).toBe(
          "PB403",
        );
      }
      expect(
        code(
          await s.as(studio, "SELECT app.update_subscription($1, $2)", [
            id,
            JSON.stringify({ planCode: "nope" }),
          ]),
        ),
      ).toBe("PB422");
    });
  });

  it("an organization has one live subscription", async () => {
    await scenario(async (s) => {
      expect(
        code(
          await s.as(studio, "SELECT app.start_subscription($1, $2)", [
            await s.orgId(A),
            JSON.stringify({ planCode: "growth" }),
          ]),
        ),
      ).toBe("PB409");
    });
  });
});

describe("prices", () => {
  it("stay private on a fresh connection, before the worker flag was ever set", async () => {
    // current_setting() is NULL there, which once let "viewer OR worker" checks pass.
    await scenario(async (s) => {
      const id = await sub(s, A);
      expect(
        code(await s.as(manager, "SELECT app.subscription_price($1, now()::date)", [id])),
      ).toBe("PB404");
      expect(
        code(
          await s.as(
            owner,
            "SELECT app.create_billing_invoice($1, NULL, 'other', NULL, NULL, 0, app.today(), $2)",
            [await s.orgId(A), JSON.stringify([{ description: "x", unitCents: 100 }])],
          ),
        ),
      ).toBe("PB403");
    });
  });

  it("the founding rate holds until its end date, with the coupon taken off", async () => {
    await scenario(async (s) => {
      const id = await sub(s, A);
      const { until } = (
        await s.admin<{ until: string }>(
          "SELECT to_char(founding_until, 'YYYY-MM-DD') AS until FROM subscriptions WHERE id = $1",
          [id],
        )
      )[0]!;
      const price = async (on: string) =>
        first<{ p: Record<string, unknown> }>(
          await s.as(owner, "SELECT app.subscription_price($1, $2::date) AS p", [id, on]),
        ).p;
      expect(await price(until)).toMatchObject({
        baseCents: 59_700,
        founding: true,
        couponPercent: 10,
        discountCents: 5_970,
        monthlyCents: 53_730,
        periodMonths: 1,
      });
      const later = (
        await s.admin<{ d: string }>("SELECT to_char($1::date + 1, 'YYYY-MM-DD') AS d", [until])
      )[0]!.d;
      expect(await price(later)).toMatchObject({
        baseCents: 69_700,
        founding: false,
        discountCents: 6_970,
        monthlyCents: 62_730,
      });
      // Managers can't see prices.
      expect(
        code(await s.as(manager, "SELECT app.subscription_price($1, now()::date)", [id])),
      ).toBe("PB404");
    });
  });

  it("extra users are $10 each a month, and the setup fee is on the first invoice", async () => {
    await scenario(async (s) => {
      const lines = await s.admin<{ description: string; amount_cents: number }>(
        `SELECT l.description, l.amount_cents FROM billing_invoice_lines l
         JOIN billing_invoices b ON b.id = l.invoice_id JOIN organizations o ON o.id = b.org_id
         WHERE o.slug = $1 ORDER BY b.period_start, l.position`,
        [B],
      );
      expect(lines.map((l) => l.amount_cents)).toEqual([69_700, 2_000, 50_000, 69_700, 2_000]);
      expect(lines[2]!.description).toBe("Setup fee");
    });
  });

  it("a new annual subscription is 10% off 12 months, and only on a 12-month term", async () => {
    await scenario(async (s) => {
      const org = await s.orgId("magnolia-notary");
      await s.admin(
        "UPDATE subscriptions SET status = 'ended', ended_at = now() WHERE org_id = $1",
        [org],
      );
      const who = { user: P.studio, org: "magnolia-notary" };
      expect(
        code(
          await s.as(who, "SELECT app.start_subscription($1, $2)", [
            org,
            JSON.stringify({ planCode: "foundation", term: "6_month", billing: "annual" }),
          ]),
        ),
      ).toBe("23514");
      const id = first<{ id: string }>(
        await s.as(who, "SELECT app.start_subscription($1, $2) AS id", [
          org,
          JSON.stringify({ planCode: "foundation", term: "12_month", billing: "annual" }),
        ]),
      ).id;
      expect(first(await s.as(worker, "SELECT app.run_billing() AS r"))).toEqual({
        r: { issued: 1, ended: 0 },
      });
      const [inv] = await s.admin<{ months: number; total_cents: number }>(
        "SELECT months, total_cents FROM billing_invoices WHERE subscription_id = $1",
        [id],
      );
      // $697 x 12 = $8,364, less 10% for paying the year upfront = $7,527.60.
      // (Before 2026-12-27 a new annual year cost 10 months: that rule now applies
      // only to annual subscriptions made before then.)
      expect(inv).toEqual({ months: 12, total_cents: 752_760 });
      // A 12-month term includes the 5-page website, with no setup fee.
      const [row] = await s.admin<{ website_value_cents: number; setup_fee_cents: number }>(
        "SELECT website_value_cents, setup_fee_cents FROM subscriptions WHERE id = $1",
        [id],
      );
      expect(row).toEqual({ website_value_cents: 300_000, setup_fee_cents: 0 });
    });
  });

  it("the billing run is for the worker and bills each period once", async () => {
    await scenario(async (s) => {
      for (const who of [studio, owner, { user: null, org: null }]) {
        expect(code(await s.as(who, "SELECT app.run_billing()"))).toBe("PB403");
      }
      expect(first(await s.as(worker, "SELECT app.run_billing() AS r"))).toEqual({
        r: { issued: 0, ended: 0 },
      });
    });
  });
});

describe("cancellation balances", () => {
  it("are the unpaid share of the website, spread evenly over the term", async () => {
    await scenario(async (s) => {
      // Northside: 12 months, 3 billed, $3,000 website: 3000 × 9 ÷ 12 = $2,250.
      const ns = await sub(s, A);
      expect(first(await s.as(owner, "SELECT app.cancellation_balance($1) AS b", [ns]))).toEqual({
        b: 225_000,
      });
      // Crumb & Copper: 6 months, 2 billed: 3000 × 4 ÷ 6 = $2,000.
      const cc = await sub(s, B);
      expect(first(await s.as(bea, "SELECT app.cancellation_balance($1) AS b", [cc]))).toEqual({
        b: 200_000,
      });
      // Month-to-month paid for the website upfront; a 3-month minimum has an existing site.
      for (const slug of ["bayou-youth", "magnolia-notary"]) {
        const id = await sub(s, slug);
        expect((await s.admin("SELECT app.cancellation_balance($1) AS b", [id]))[0]).toEqual({
          b: 0,
        });
      }
    });
  });

  it("are billed on cancelling; modules stay on until the date, then the plan ends", async () => {
    await scenario(async (s) => {
      const id = await sub(s, A);
      const later = first<{ r: { balanceCents: number; invoiceId: string } }>(
        await s.as(
          studio,
          "SELECT app.cancel_subscription($1, app.today() + 20, 'Moving away') AS r",
          [id],
        ),
      ).r;
      expect(later.balanceCents).toBe(225_000);
      const [inv] = await s.admin<{ kind: string; total_cents: number; status: string }>(
        "SELECT kind, total_cents, status FROM billing_invoices WHERE id = $1",
        [later.invoiceId],
      );
      expect(inv).toEqual({ kind: "cancellation", total_cents: 225_000, status: "open" });
      expect(await hasModule(s, A, "crm")).toBe(true);
      // Can't cancel twice.
      expect(
        code(await s.as(studio, "SELECT app.cancel_subscription($1, app.today(), '')", [id])),
      ).toBe("PB409");
      // When the date comes, the run ends it and the modules go off.
      await s.admin("UPDATE subscriptions SET cancel_effective_on = app.today() WHERE id = $1", [
        id,
      ]);
      expect(first(await s.as(worker, "SELECT app.run_billing() AS r"))).toEqual({
        r: { issued: 0, ended: 1 },
      });
      expect(await hasModule(s, A, "crm")).toBe(false);
      const [org] = await s.admin<{ plan_code: string | null }>(
        "SELECT plan_code FROM organizations WHERE slug = $1",
        [A],
      );
      expect(org!.plan_code).toBeNull();
      // An ended subscription can't be changed.
      expect(
        code(
          await s.admin("UPDATE subscriptions SET extra_users = 1 WHERE id = $1", [id]).then(
            () => ({ ok: true, rows: [] }) as Out,
            (e: { code: string }) => ({ ok: false, code: e.code, message: "" }) as Out,
          ),
        ),
      ).toBe("PB409");
    });
  });

  it("cancelling today ends the plan at once; only the studio cancels", async () => {
    await scenario(async (s) => {
      const id = await sub(s, B);
      expect(
        code(await s.as(bea, "SELECT app.cancel_subscription($1, app.today(), '')", [id])),
      ).toBe("PB403");
      first(
        await s.as(
          { user: P.studio, org: B },
          "SELECT app.cancel_subscription($1, app.today(), '')",
          [id],
        ),
      );
      expect(await hasModule(s, B, "invoices")).toBe(false);
    });
  });
});

describe("payment records", () => {
  it("record when each Proof & Batter invoice was paid, early or late", async () => {
    await scenario(async (s) => {
      const recs = await s.admin<{ days_late: number | null; status: string }>(
        `SELECT pr.days_late, pr.status FROM payment_records pr JOIN billing_invoices b ON b.id = pr.billing_invoice_id
         JOIN organizations o ON o.id = b.org_id WHERE o.slug = $1 ORDER BY b.period_start`,
        [A],
      );
      expect(recs).toEqual([
        { days_late: -2, status: "paid" },
        { days_late: 3, status: "paid" },
        { days_late: null, status: "open" },
      ]);
    });
  });

  it("the owner pays through a payment page; only the worker records it", async () => {
    await scenario(async (s) => {
      const inv = await billingBy(s, "0003");
      const add =
        "SELECT app.add_payment('billing', $1, 'memory', 'pay_test_pb', $2, 'https://pay.example/x') AS id";
      for (const who of [manager, staff, bea, { user: P.studio, org: B }]) {
        expect(code(await s.as(who, add, [inv.id, inv.total_cents]))).toBe("PB404");
      }
      first(await s.as(owner, add, [inv.id, inv.total_cents]));
      expect(
        rows(await s.as(owner, "SELECT app.open_payment('billing', $1) AS p", [inv.id]))[0],
      ).toMatchObject({ p: { ref: "pay_test_pb", url: "https://pay.example/x" } });
      const record = "SELECT app.record_payment('memory', 'pay_test_pb', 'succeeded', $1) AS r";
      expect(code(await s.as(owner, record, [inv.total_cents]))).toBe("PB403");
      expect(first(await s.as(worker, record, [inv.total_cents]))).toMatchObject({
        r: { result: "recorded", purpose: "billing" },
      });
      expect(first(await s.as(worker, record, [inv.total_cents]))).toEqual({
        r: { result: "already_recorded" },
      });
      const [pr] = await s.admin<{ status: string; days_late: number }>(
        "SELECT status, days_late FROM payment_records WHERE billing_invoice_id = $1",
        [inv.id],
      );
      const { late } = (
        await s.admin<{ late: number }>("SELECT app.today() - $1::date AS late", [inv.due_on])
      )[0]!;
      expect(pr).toEqual({ status: "paid", days_late: late });
    });
  });

  it("a studio admin marks a check paid or voids an invoice, and it is audited", async () => {
    await scenario(async (s) => {
      const inv = await billingBy(s, "0003");
      expect(
        code(
          await s.as(owner, "SELECT app.mark_billing_invoice_paid($1, app.today(), 'check')", [
            inv.id,
          ]),
        ),
      ).toBe("PB403");
      expect(
        code(
          await s.as(studio, "SELECT app.mark_billing_invoice_paid($1, app.today() + 1, 'check')", [
            inv.id,
          ]),
        ),
      ).toBe("PB422");
      first(
        await s.as(studio, "SELECT app.mark_billing_invoice_paid($1, $2::date, 'Check 1042')", [
          inv.id,
          inv.due_on,
        ]),
      );
      const [pr] = await s.admin<{ days_late: number }>(
        "SELECT days_late FROM payment_records WHERE billing_invoice_id = $1",
        [inv.id],
      );
      expect(pr!.days_late).toBe(0);
      expect(
        code(await s.as(studio, "SELECT app.void_billing_invoice($1, 'oops')", [inv.id])),
      ).toBe("PB409");
      const actions = await s.admin<{ action: string }>(
        "SELECT action FROM audit_log WHERE target_id = $1",
        [inv.id],
      );
      expect(actions.map((a) => a.action)).toEqual(["billing_invoice.marked_paid"]);
    });
  });
});

describe("client invoices", () => {
  it("owners and managers see and write them; staff and others do not", async () => {
    await scenario(async (s) => {
      for (const who of [bea, milo]) {
        expect(rows(await s.as(who, "SELECT id FROM invoices")).length).toBe(3);
      }
      for (const who of [{ user: SKY, org: B }, owner, { user: P.otherOwner, org: A }]) {
        expect(
          rows(
            await s.as(
              who,
              "SELECT id FROM invoices WHERE org_id = (SELECT id FROM organizations WHERE slug = 'crumb-and-copper')",
            ),
          ),
        ).toEqual([]);
      }
      const org = await s.orgId(B);
      expect(
        code(
          await s.as(
            { user: SKY, org: B },
            "INSERT INTO invoices (org_id, contact_id, created_by) VALUES ($1, $2, $3)",
            [org, await camContact(s), await s.userId(SKY)],
          ),
        ),
      ).toBe("42501");
      // Northside's owner, with Crumb & Copper's id, can't write there.
      expect(
        code(
          await s.as(
            owner,
            "INSERT INTO invoices (org_id, contact_id, created_by) VALUES ($1, $2, $3)",
            [org, await camContact(s), await s.userId(P.owner)],
          ),
        ),
      ).toBe("42501");
    });
  });

  it("total their lines with the discount, and only drafts change", async () => {
    await scenario(async (s) => {
      const inv = await draft(
        s,
        [
          ["Sandwich platter", 2, 4_500],
          ["Delivery", 1, 1_500],
          ["Half-hour setup", 0.5, 4_000],
        ],
        { discount: 10 },
      );
      expect(
        first(
          await s.as(
            milo,
            "SELECT subtotal_cents, discount_cents, total_cents FROM invoices WHERE id = $1",
            [inv],
          ),
        ),
      ).toEqual({ subtotal_cents: 12_500, discount_cents: 1_250, total_cents: 11_250 });
      expect(
        code(
          await s.as(
            milo,
            "UPDATE invoices SET memo = 'Account 1234 5678 9012 3456' WHERE id = $1",
            [inv],
          ),
        ),
      ).toBe("23514");
      expect(first(await s.as(milo, "SELECT app.send_invoice($1) AS r", [inv]))).toEqual({
        r: { number: "INV-0003" },
      });
      expect(
        code(
          await s.as(milo, "UPDATE invoice_lines SET unit_cents = 1 WHERE invoice_id = $1", [inv]),
        ),
      ).toBe("PB409");
      expect(code(await s.as(milo, "UPDATE invoices SET title = 'x' WHERE id = $1", [inv]))).toBe(
        "PB409",
      );
      expect(
        rows(await s.as(milo, "DELETE FROM invoices WHERE id = $1 RETURNING id", [inv])),
      ).toEqual([]);
      expect(code(await s.as(milo, "SELECT app.send_invoice($1)", [inv]))).toBe("PB409");
      // A draft can be deleted, lines and all.
      const other = await draft(s, [["Cookies", 1, 1_000]]);
      expect(
        rows(await s.as(milo, "DELETE FROM invoices WHERE id = $1 RETURNING id", [other])).length,
      ).toBe(1);
    });
  });

  it("need the invoices module, a total and a customer with an email who is not a minor", async () => {
    await scenario(async (s) => {
      const empty = await draft(s, []);
      expect(code(await s.as(milo, "SELECT app.send_invoice($1)", [empty]))).toBe("PB422");
      await s.admin(
        "UPDATE organizations SET module_overrides = module_overrides || '{\"invoices\": false}' WHERE slug = $1",
        [B],
      );
      expect(
        code(
          await s.as(
            milo,
            "INSERT INTO invoices (org_id, contact_id, created_by) VALUES ($1, $2, $3)",
            [await s.orgId(B), await camContact(s), await s.userId(MILO)],
          ),
        ),
      ).toBe("42501");
    });
  });

  it("customers see their own sent invoices in the portal, never drafts, and can pay", async () => {
    await scenario(async (s) => {
      const d = await draft(s, [["Cookies", 1, 1_000]]);
      const seen = rows<{ number: string }>(
        await s.as(cam, "SELECT number FROM invoices ORDER BY number"),
      );
      expect(seen.map((r) => r.number)).toEqual(["EST-0001", "INV-0001", "INV-0002"]);
      expect(rows(await s.as(cam, "SELECT id FROM invoices WHERE id = $1", [d]))).toEqual([]);
      expect(
        rows(await s.as(cam, "SELECT description FROM invoice_lines WHERE invoice_id = $1", [d])),
      ).toEqual([]);
      expect(rows(await s.as(cam, "SELECT id FROM payments"))).toEqual([]);
      const inv = await invoiceBy(s, "INV-0002");
      const add =
        "SELECT app.add_payment('invoice', $1, 'memory', $2, $3, 'https://pay.example/i') AS id";
      expect(code(await s.as(cam, add, [inv.id, "pay_cam_x", inv.total_cents + 1]))).toBe("PB422");
      first(await s.as(cam, add, [inv.id, "pay_cam_1", inv.total_cents]));
      // An estimate is not paid.
      const est = await invoiceBy(s, "EST-0001");
      expect(code(await s.as(cam, add, [est.id, "pay_cam_2", 100]))).toBe("PB404");
      // Northside's owner can't start a payment on Crumb & Copper's invoice.
      expect(code(await s.as(owner, add, [inv.id, "pay_cam_3", 100]))).toBe("PB404");
      // The customer's signed link works through the worker; it never shows drafts.
      expect(code(await s.as({ user: null }, "SELECT app.invoice_public($1)", [inv.id]))).toBe(
        "PB403",
      );
      expect(
        first(await s.as(worker, "SELECT app.invoice_public($1) AS v", [inv.id])),
      ).toMatchObject({
        v: { number: "INV-0002", canPay: true, lines: [{ description: "Pastry tray for 20" }, {}] },
      });
      expect(first(await s.as(worker, "SELECT app.invoice_public($1) AS v", [d]))).toEqual({
        v: null,
      });
      // The payment account is for people in the organization (and the worker).
      expect(first(await s.as(cam, "SELECT app.pay_account(app.current_org_id()) AS a"))).toEqual({
        a: { provider: "memory", account: "acct_memory_crumb" },
      });
      expect(
        first(
          await s.as(
            { user: P.owner, orgId: await s.orgId(B) },
            "SELECT app.pay_account($1) AS a",
            [await s.orgId(B)],
          ),
        ),
      ).toEqual({ a: null });
    });
  });

  it("are marked paid only by the processor's webhook, with the right amount", async () => {
    await scenario(async (s) => {
      const inv = await invoiceBy(s, "INV-0002");
      first(
        await s.as(milo, "SELECT app.add_payment('invoice', $1, 'memory', 'pay_inv2', $2, 'u')", [
          inv.id,
          inv.total_cents,
        ]),
      );
      const rec = "SELECT app.record_payment('memory', 'pay_inv2', 'succeeded', $1) AS r";
      expect(code(await s.as(bea, rec, [inv.total_cents]))).toBe("PB403");
      expect(code(await s.as(worker, rec, [inv.total_cents - 1]))).toBe("PB422");
      expect(first(await s.as(worker, rec, [inv.total_cents]))).toMatchObject({
        r: { result: "recorded", purpose: "invoice", targetId: inv.id },
      });
      expect(
        first(
          await s.as(cam, "SELECT status, amount_paid_cents FROM invoices WHERE id = $1", [inv.id]),
        ),
      ).toEqual({ status: "paid", amount_paid_cents: inv.total_cents });
      expect(
        first(await s.as(worker, "SELECT app.receipt_details('invoice', $1) AS d", [inv.id])),
      ).toMatchObject({ d: { email: CAM, number: "INV-0002", status: "paid" } });
      expect(code(await s.as(bea, "SELECT app.receipt_details('invoice', $1)", [inv.id]))).toBe(
        "PB403",
      );
      // A refund reopens it.
      first(
        await s.as(worker, "SELECT app.record_payment('memory', 'pay_inv2', 'refunded', $1)", [
          inv.total_cents,
        ]),
      );
      expect(
        first(
          await s.as(milo, "SELECT status, amount_paid_cents FROM invoices WHERE id = $1", [
            inv.id,
          ]),
        ),
      ).toEqual({ status: "sent", amount_paid_cents: 0 });
      // A paid invoice can't be voided; an open one can.
      expect(
        code(
          await s.as(milo, "SELECT app.void_invoice($1)", [(await invoiceBy(s, "INV-0001")).id]),
        ),
      ).toBe("PB409");
    });
  });
});

describe("estimates and deposits", () => {
  it("the customer accepts; the business makes a deposit and a final invoice", async () => {
    await scenario(async (s) => {
      const est = await invoiceBy(s, "EST-0001");
      expect(code(await s.as(milo, "SELECT app.invoice_from_estimate($1, 50)", [est.id]))).toBe(
        "PB409",
      );
      expect(
        code(await s.as({ user: SKY, org: B }, "SELECT app.answer_estimate($1, true)", [est.id])),
      ).toBe("PB404");
      first(await s.as(cam, "SELECT app.answer_estimate($1, true)", [est.id]));
      expect(code(await s.as(cam, "SELECT app.answer_estimate($1, false)", [est.id]))).toBe(
        "PB409",
      );
      expect(code(await s.as(cam, "SELECT app.invoice_from_estimate($1, 50)", [est.id]))).toBe(
        "PB404",
      );
      expect(code(await s.as(milo, "SELECT app.invoice_from_estimate($1, 95)", [est.id]))).toBe(
        "PB422",
      );
      const r = first<{ r: { invoiceId: string; depositId: string } }>(
        await s.as(milo, "SELECT app.invoice_from_estimate($1, 50) AS r", [est.id]),
      ).r;
      const out = await s.admin<{ id: string; kind: string; status: string; total_cents: number }>(
        "SELECT id, kind, status, total_cents FROM invoices WHERE id IN ($1, $2) ORDER BY kind",
        [r.depositId, r.invoiceId],
      );
      expect(out.map(({ kind, status, total_cents }) => ({ kind, status, total_cents }))).toEqual([
        { kind: "deposit", status: "draft", total_cents: 42_750 },
        { kind: "invoice", status: "draft", total_cents: 42_750 },
      ]);
      expect(code(await s.as(milo, "SELECT app.invoice_from_estimate($1, 0)", [est.id]))).toBe(
        "PB409",
      );
      expect(first(await s.as(milo, "SELECT app.send_invoice($1) AS r", [r.depositId]))).toEqual({
        r: { number: "INV-0003" },
      });
    });
  });
});

describe("payment accounts", () => {
  it("owners connect and disconnect; only the processor turns an account on", async () => {
    await scenario(async (s) => {
      const org = await s.orgId("bayou-youth");
      const bayouOwner = (
        await s.admin<{ email: string }>(
          `SELECT u.email FROM memberships m JOIN users u ON u.id = m.user_id
           WHERE m.org_id = $1 AND m.role = 'owner' LIMIT 1`,
          [org],
        )
      )[0]!.email;
      const who = { user: bayouOwner, org: "bayou-youth" };
      expect(
        code(
          await s.as(
            who,
            "INSERT INTO processor_accounts (org_id, provider, account_ref, status) VALUES ($1, 'memory', 'acct_b', 'active')",
            [org],
          ),
        ),
      ).toBe("42501");
      first(
        await s.as(
          who,
          "INSERT INTO processor_accounts (org_id, provider, account_ref) VALUES ($1, 'memory', 'acct_b') RETURNING status",
          [org],
        ),
      );
      expect(
        code(
          await s.as(who, "UPDATE processor_accounts SET status = 'active' WHERE org_id = $1", [
            org,
          ]),
        ),
      ).toBe("42501");
      expect(
        code(
          await s.as(who, "SELECT app.update_processor_account('memory', 'acct_b', true, true)"),
        ),
      ).toBe("PB403");
      first(
        await s.as(worker, "SELECT app.update_processor_account('memory', 'acct_b', true, true)"),
      );
      expect(
        first(await s.as(who, "SELECT status, charges_enabled FROM processor_accounts")),
      ).toEqual({ status: "active", charges_enabled: true });
      // Managers and staff don't see the account; the owner can disconnect it.
      expect(rows(await s.as(manager, "SELECT * FROM processor_accounts"))).toEqual([]);
      expect(
        rows(
          await s.as(who, "UPDATE processor_accounts SET status = 'disconnected' RETURNING status"),
        ),
      ).toEqual([{ status: "disconnected" }]);
    });
  });
});

describe("donations", () => {
  const give = "SELECT app.start_donation($1, $2) AS r";
  const gift = {
    amountCents: 2_500,
    name: "Rae Donor",
    email: "rae@example.com",
    fund: "Food pantry",
  };

  it("are for nonprofits with a working payment account", async () => {
    await scenario(async (s) => {
      expect(code(await s.as({ user: null }, give, [B, JSON.stringify(gift)]))).toBe("PB404");
      expect(code(await s.as({ user: null }, give, ["bayou-youth", JSON.stringify(gift)]))).toBe(
        "PB409",
      );
      await s.admin(
        "UPDATE processor_accounts SET status = 'restricted' WHERE account_ref = 'acct_memory_northside'",
      );
      expect(code(await s.as({ user: null }, give, [A, JSON.stringify(gift)]))).toBe("PB409");
      expect(
        code(
          await s
            .admin(
              `INSERT INTO donations (org_id, donor_name, amount_cents) VALUES ($1, 'x', 500)`,
              [await s.orgId(B)],
            )
            .then(
              () => ({ ok: true, rows: [] }) as Out,
              (e: { code: string }) => ({ ok: false, code: e.code, message: "" }) as Out,
            ),
        ),
      ).toBe("PB422");
    });
  });

  it("a one-time gift is paid, receipted and recorded on a donor", async () => {
    await scenario(async (s) => {
      expect(
        code(await s.as({ user: null }, give, [A, JSON.stringify({ ...gift, amountCents: 50 })])),
      ).toBe("PB422");
      const r = first<{ r: { donationId: string; accountRef: string } }>(
        await s.as({ user: null }, give, [A, JSON.stringify(gift)]),
      ).r;
      expect(r.accountRef).toBe("acct_memory_northside");
      const add =
        "SELECT app.add_payment('donation', $1, 'memory', $2, 2500, 'https://pay.example/d')";
      first(await s.as({ user: null }, add, [r.donationId, "pay_gift_1"]));
      // One payment page per gift.
      expect(code(await s.as({ user: null }, add, [r.donationId, "pay_gift_2"]))).toBe("PB404");
      // Nobody outside sees the pending gift.
      expect(rows(await s.as({ user: null, org: A }, "SELECT id FROM donations"))).toEqual([]);
      first(
        await s.as(
          worker,
          "SELECT app.record_payment('memory', 'pay_gift_1', 'succeeded', 2500) AS r",
        ),
      );
      const [d] = await s.admin<{ status: string; receipt_number: string; contact_id: string }>(
        "SELECT status, receipt_number, contact_id FROM donations WHERE id = $1",
        [r.donationId],
      );
      expect(d).toMatchObject({ status: "succeeded", receipt_number: "R-00007" });
      const [c] = await s.admin<{ contact_type: string; source: string }>(
        "SELECT contact_type, source FROM contacts WHERE id = $1",
        [d!.contact_id],
      );
      expect(c).toEqual({ contact_type: "donor", source: "donation" });
      // The receipt is service email, with a consent record for the new donor.
      const consents = await s.admin<{ purpose: string; source: string; address: string }>(
        "SELECT purpose, source, address::text FROM consents WHERE contact_id = $1",
        [d!.contact_id],
      );
      expect(consents).toEqual([
        { purpose: "service", source: "donation", address: "rae@example.com" },
      ]);
      const receipt = await s.admin<{ n: string }>(
        "SELECT count(*) AS n FROM jobs WHERE kind = 'receipt.send' AND payload ->> 'id' = $1",
        [r.donationId],
      );
      expect(Number(receipt[0]!.n)).toBe(1);
      expect(
        first(
          await s.as(worker, "SELECT app.receipt_details('donation', $1) AS d", [r.donationId]),
        ),
      ).toMatchObject({
        d: { receiptNumber: "R-00007", amountCents: 2500, receivedOn: expect.any(String) },
      });
      expect(code(await s.as(owner, "SELECT app.mark_receipt_sent($1)", [r.donationId]))).toBe(
        "PB403",
      );
    });
  });

  it("a monthly gift is recorded each time the processor charges it", async () => {
    await scenario(async (s) => {
      const r = first<{ r: { recurringId: string } }>(
        await s.as({ user: null }, give, [A, JSON.stringify({ ...gift, monthly: true })]),
      ).r;
      first(
        await s.as({ user: null }, "SELECT app.attach_recurring_ref($1, 'memory', 'cs_rae')", [
          r.recurringId,
        ]),
      );
      expect(
        code(
          await s.as({ user: null }, "SELECT app.attach_recurring_ref($1, 'memory', 'sub_other')", [
            r.recurringId,
          ]),
        ),
      ).toBe("PB404");
      // The checkout finishes: the processor's subscription id replaces the checkout's.
      const confirm = "SELECT app.confirm_recurring_ref('memory', 'cs_rae', 'sub_rae') AS r";
      expect(code(await s.as({ user: null }, confirm))).toBe("PB403");
      expect(first(await s.as(worker, confirm))).toMatchObject({ r: { result: "recorded" } });
      expect(first(await s.as(worker, confirm))).toEqual({ r: { result: "already_recorded" } });
      const charge = "SELECT app.record_recurring_gift('memory', 'sub_rae', $1, 2500) AS r";
      expect(code(await s.as({ user: null }, charge, ["pay_rae_1"]))).toBe("PB403");
      expect(first(await s.as(worker, charge, ["pay_rae_1"]))).toMatchObject({
        r: { result: "recorded" },
      });
      expect(first(await s.as(worker, charge, ["pay_rae_1"]))).toEqual({
        r: { result: "already_recorded" },
      });
      first(await s.as(worker, charge, ["pay_rae_2"]));
      const n = await s.admin<{ n: string }>(
        "SELECT count(*) AS n FROM donations WHERE recurring_id = $1 AND status = 'succeeded'",
        [r.recurringId],
      );
      expect(Number(n[0]!.n)).toBe(2);
      first(await s.as(worker, "SELECT app.end_recurring_gift('memory', 'sub_rae')"));
      expect(first(await s.as(worker, charge, ["pay_rae_3"]))).toEqual({
        r: { result: "ignored" },
      });
    });
  });

  it("owners and managers see gifts and record checks; donors see their own", async () => {
    await scenario(async (s) => {
      for (const who of [owner, manager]) {
        expect(rows(await s.as(who, "SELECT id FROM donations")).length).toBe(6);
      }
      for (const who of [
        staff,
        { user: P.volunteer, org: A },
        bea,
        { user: P.otherOwner, org: A },
      ]) {
        expect(rows(await s.as(who, "SELECT id FROM donations"))).toEqual([]);
      }
      const mine = rows<{ donor_name: string }>(
        await s.as({ user: P.member, org: A }, "SELECT donor_name FROM donations"),
      );
      expect(mine).toEqual([{ donor_name: "Maria Member" }]);
      const ns = await s.orgId(A);
      const check = JSON.stringify({ name: "Ada Giver", amountCents: 10_000, method: "check" });
      expect(code(await s.as(staff, "SELECT app.record_offline_gift($1, $2)", [ns, check]))).toBe(
        "PB403",
      );
      expect(
        code(
          await s.as(manager, "SELECT app.record_offline_gift($1, $2)", [
            ns,
            JSON.stringify({ name: "Ada Giver", amountCents: 10_000, method: "online" }),
          ]),
        ),
      ).toBe("PB422");
      const id = first<{ id: string }>(
        await s.as(manager, "SELECT app.record_offline_gift($1, $2) AS id", [ns, check]),
      ).id;
      expect(
        first(
          await s.as(
            manager,
            "SELECT status, receipt_number, method FROM donations WHERE id = $1",
            [id],
          ),
        ),
      ).toEqual({ status: "succeeded", receipt_number: "R-00007", method: "check" });
      expect(
        code(
          await s.as(
            manager,
            "INSERT INTO donations (org_id, donor_name, amount_cents) VALUES ($1, 'x', 500)",
            [ns],
          ),
        ),
      ).toBe("42501");
      expect(
        code(await s.as(manager, "UPDATE donations SET amount_cents = 1 WHERE id = $1", [id])),
      ).toBe("42501");
    });
  });
});
