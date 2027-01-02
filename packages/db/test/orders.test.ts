/**
 * Orders from Proof & Batter (migration 0020): asking charges nothing, only the
 * studio sets a price, only the owner approves it (the price they saw), and work
 * can't start until the invoice is paid.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

type Who = Parameters<Scenario["as"]>[0];
const owner: Who = { user: P.owner, org: A };
const manager: Who = { user: P.manager, org: A };
const studio: Who = { user: P.studio, org: A };
const worker = { user: null, worker: true };
type Out = Awaited<ReturnType<Scenario["as"]>>;
const code = (o: Out) => (o.ok ? "ok" : `${o.code} ${o.message}`);
const rows = (o: Out) => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows as Record<string, unknown>[];
};
const SHIRTS = { kind: "merchandise", merchType: "shirts", quantity: 40, details: "Black" };
const place = async (s: Scenario, p: unknown, who = manager) =>
  s.as(who, "SELECT app.place_order($1, $2) AS id", [await s.orgId(A), JSON.stringify(p)]);
const placed = async (s: Scenario, p: unknown = SHIRTS) => rows(await place(s, p))[0]!.id as string;
const price = (s: Scenario, id: string, cents: number | null, who = studio) =>
  s.as(who, "SELECT app.price_order($1, $2, 'Includes printing')", [id, cents]);
const answer = (s: Scenario, id: string, yes: boolean, cents: number | null, who = owner) =>
  s.as(who, "SELECT app.answer_order($1, $2, $3, '') AS r", [id, yes, cents]);
const status = (s: Scenario, id: string, to: string, reason = "", who = studio) =>
  s.as(who, "SELECT app.set_order_status($1, $2, $3)", [id, to, reason]);
const order = async (s: Scenario, id: string) =>
  (await s.admin("SELECT * FROM studio_orders WHERE id = $1", [id]))[0]!;
const invoices = async (s: Scenario) =>
  Number(
    (
      await s.admin("SELECT count(*) AS n FROM billing_invoices WHERE org_id = $1", [
        await s.orgId(A),
      ])
    )[0]!.n,
  );

describe("asking", () => {
  it("is for owners and managers, and charges nothing", async () => {
    await scenario(async (s) => {
      const before = await invoices(s);
      for (const user of [P.staff, P.member])
        expect(code(await place(s, SHIRTS, { user, org: A }))).toMatch(/^PB40/);
      expect(code(await place(s, SHIRTS, owner))).toBe("ok");
      const r = await order(s, await placed(s));
      expect(r).toMatchObject({
        status: "requested",
        title: "Merchandise: 40 shirts",
        price_cents: null,
        invoice_id: null,
      });
      expect(await invoices(s)).toBe(before);
      // Nobody writes the table directly.
      for (const who of [owner, studio])
        expect(code(await s.as(who, "UPDATE studio_orders SET price_cents = 1"))).toMatch(/^42501/);
    });
  });

  it("names the pieces of a partial upgrade, and takes only one-time things on the list", async () => {
    await scenario(async (s) => {
      const id = await placed(s, {
        kind: "partial_upgrade",
        productCodes: ["email_campaign", "graphics_4"],
      });
      expect((await order(s, id)).title).toBe(
        "Partial upgrade: 4 additional branded graphics with captions, Additional email campaign",
      );
      for (const bad of [["dva"], ["branding_print"], ["content_scheduling"], ["nope"], []])
        expect(
          code(await place(s, { kind: "partial_upgrade", productCodes: bad })),
          String(bad),
        ).toBe("PB422 unknown_product");
      await s.admin("UPDATE products SET available = false WHERE code = 'graphics_4'");
      expect(code(await place(s, { kind: "partial_upgrade", productCodes: ["graphics_4"] }))).toBe(
        "PB422 unknown_product",
      );
    });
  });

  it("makes a full upgrade the next plan up, and none at the top", async () => {
    await scenario(async (s) => {
      const set = (p: string) =>
        s.admin("UPDATE organizations SET plan_code = $2 WHERE slug = $1", [A, p]);
      await set("growth");
      expect(await order(s, await placed(s, { kind: "full_upgrade" }))).toMatchObject({
        plan_code: "managed",
        title: "Full upgrade, one time: everything in Managed",
      });
      await set("partner");
      expect(code(await place(s, { kind: "full_upgrade" }))).toBe("PB409 no_bigger_plan");
    });
  });

  it("refuses a past date, a missing amount, and a flood", async () => {
    await scenario(async (s) => {
      expect(code(await place(s, { ...SHIRTS, neededOn: "2020-01-01" }))).toBe(
        "PB422 invalid_date",
      );
      expect(code(await place(s, { ...SHIRTS, quantity: null }))).toBe("PB422 invalid_quantity");
      expect(code(await place(s, { kind: "other" }))).toBe("PB422 invalid_details");
      for (let i = 0; i < 20; i++) await placed(s);
      expect(code(await place(s, SHIRTS))).toBe("PB409 too_many_orders");
    });
  });
});

describe("the price and the answer", () => {
  it("is the studio's price, and the owner's decision alone", async () => {
    await scenario(async (s) => {
      const id = await placed(s);
      expect(code(await price(s, id, 14500, owner))).toMatch(/^PB403/);
      expect(code(await answer(s, id, true, 14500))).toBe("PB409 already_answered");
      expect(code(await price(s, id, 0))).toBe("PB422 price_required");
      expect(code(await price(s, id, 14500))).toBe("ok");
      expect(code(await answer(s, id, true, 14500, manager))).toBe("PB403 owners_only");
      expect(code(await answer(s, id, true, 14500, studio))).toBe("PB403 owners_only");
      // The price moved after the owner opened the page.
      expect(code(await price(s, id, 20000))).toBe("ok");
      const before = await invoices(s);
      expect(code(await answer(s, id, true, 14500))).toBe("PB409 price_changed");
      expect(await invoices(s)).toBe(before);
      expect(code(await answer(s, id, true, 20000))).toBe("ok");
      const r = await order(s, id);
      expect(r).toMatchObject({ status: "approved", price_cents: 20000, paid_at: null });
      const inv = await s.admin("SELECT * FROM billing_invoices WHERE id = $1", [r.invoice_id]);
      expect(inv[0]).toMatchObject({ total_cents: 20000, status: "open", kind: "addon" });
      // Once only, and the price is settled.
      expect(code(await answer(s, id, true, 20000))).toBe("PB409 already_answered");
      expect(code(await price(s, id, 1))).toBe("PB409 order_closed");
      // The worker's rights lasted only for that call.
      expect(code(await s.as(owner, "SELECT app.order_details($1)", [id]))).toMatch(/^PB403/);
    });
  });

  it("starts only once paid, and follows its invoice", async () => {
    await scenario(async (s) => {
      const id = await placed(s);
      await price(s, id, 5000);
      await answer(s, id, true, 5000);
      const inv = (await order(s, id)).invoice_id;
      expect(code(await status(s, id, "in_progress"))).toBe("PB409 order_not_paid");
      expect(code(await status(s, id, "in_progress", "", owner))).toMatch(/^PB403/);
      await s.admin(
        "UPDATE billing_invoices SET status = 'paid', paid_on = app.today(), paid_at = now() WHERE id = $1",
        [inv],
      );
      expect((await order(s, id)).paid_at).not.toBeNull();
      expect(code(await status(s, id, "done"))).toBe("PB409 order_closed");
      expect(code(await status(s, id, "in_progress"))).toBe("ok");
      expect(code(await status(s, id, "done"))).toBe("ok");
      expect((await order(s, id)).status).toBe("done");
    });
    await scenario(async (s) => {
      const id = await placed(s);
      await price(s, id, 5000);
      await answer(s, id, true, 5000);
      await s.as(studio, "SELECT app.void_billing_invoice($1, 'Made by mistake')", [
        (await order(s, id)).invoice_id,
      ]);
      expect(await order(s, id)).toMatchObject({
        status: "cancelled",
        closed_reason: "Invoice voided",
      });
    });
  });

  it("can be turned down by either side, and cancelled before it's approved", async () => {
    await scenario(async (s) => {
      const a = await placed(s);
      expect(code(await status(s, a, "declined"))).toBe("PB422 say_why");
      expect(code(await status(s, a, "declined", "We don't print those"))).toBe("ok");
      const b = await placed(s);
      await price(s, b, 900);
      const before = await invoices(s);
      expect(code(await answer(s, b, false, null))).toBe("ok");
      expect(await invoices(s)).toBe(before);
      const c = await placed(s);
      expect(code(await status(s, c, "cancelled", "", manager))).toBe("ok");
      expect(code(await status(s, c, "cancelled", "", manager))).toBe("PB409 order_closed");
    });
  });

  it("keeps artwork inside the organization's own storage, until it's approved", async () => {
    await scenario(async (s) => {
      const id = await placed(s);
      const art = (key: string) =>
        s.as(manager, "SELECT app.set_order_artwork($1, $2, 'logo.png', 'image/png')", [id, key]);
      expect(code(await art(`orgs/${await s.orgId(B)}/orders/x`))).toMatch(/^23514/);
      expect(code(await art(`orgs/${await s.orgId(A)}/orders/x`))).toBe("ok");
      await price(s, id, 100);
      await answer(s, id, true, 100);
      expect(code(await art(`orgs/${await s.orgId(A)}/orders/y`))).toBe("PB409 order_closed");
    });
  });
});

describe("who sees what", () => {
  it("shows orders to owners, managers and the studio only", async () => {
    await scenario(async (s) => {
      await placed(s);
      const seen = async (who: Who) => rows(await s.as(who, "SELECT id FROM studio_orders")).length;
      expect(await seen(owner)).toBe(1);
      expect(await seen(manager)).toBe(1);
      expect(await seen({ user: P.studio, org: null })).toBe(1);
      for (const user of [P.staff, P.member]) expect(await seen({ user, org: A })).toBe(0);
    });
  });

  it("queues one email for the studio and one per price for the owners", async () => {
    await scenario(async (s) => {
      const id = await placed(s);
      await price(s, id, 100);
      await price(s, id, 100);
      await price(s, id, 200);
      const jobs = await s.admin("SELECT kind FROM jobs WHERE payload->>'orderId' = $1", [id]);
      expect(jobs.map((j) => j.kind).sort()).toEqual([
        "order.priced",
        "order.priced",
        "order.requested",
      ]);
      const d = rows(await s.as(worker, "SELECT app.order_details($1) AS r", [id]))[0]!.r;
      expect(d).toMatchObject({ orgSlug: A, priceCents: 200, owners: [P.owner] });
    });
  });
});

describe("money received", () => {
  it("adds customers' payments and gifts, less what went back, in the last six months or four years", async () => {
    await scenario(async (s) => {
      const org = await s.orgId(A);
      const get = async (by: string, who = owner) =>
        rows(
          await s.as(
            who,
            "SELECT starts_on::text AS d, cents::int AS c FROM app.money_received($1, $2)",
            [org, by],
          ),
        );
      const before = (await get("month")).at(-1)!.c as number;
      expect(await get("month")).toHaveLength(6);
      expect(await get("year")).toHaveLength(4);
      await s.admin(
        `INSERT INTO donations (org_id, donor_name, amount_cents, refunded_cents, method, source, status, received_on)
         SELECT id, 'X', 5000, 2000, 'check', 'manual', 'succeeded', (now() AT TIME ZONE timezone)::date
         FROM organizations WHERE id = $1`,
        [org],
      );
      expect((await get("month")).at(-1)!.c).toBe(before + 3000);
      // Someone who can't see money counts none of it.
      for (const r of await get("month", { user: P.staff, org: A })) expect(r.c).toBe(0);
    });
  });
});
