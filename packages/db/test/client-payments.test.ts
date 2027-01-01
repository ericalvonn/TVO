/**
 * Phase 10 part 5: refunds, disputes and disconnecting (migration 0018).
 * A part refund shows on what was paid and a full one reopens it, for client
 * invoices and for Proof & Batter's own; a lost dispute counts as returned
 * money; a disconnected account says when and why, and queues closing the
 * payment pages customers have open.
 */
import { describe, expect, it } from "vitest";
import { A, B, P, scenario, type Scenario } from "./scenario.js";

const worker = { user: null, worker: true };
const owner = { user: P.owner, org: A };
const bea = { user: P.otherOwner, org: B };
const milo = { user: "milo.manager@crumbandcopper.example.com", org: B };

type Out = Awaited<ReturnType<Scenario["as"]>>;
const first = (o: Out): Record<string, unknown> => {
  if (!o.ok) throw new Error(`${o.code}: ${o.message}`);
  return o.rows[0] as Record<string, unknown>;
};
const code = (o: Out) => (o.ok ? "ok" : o.code);
const refund = async (s: Scenario, ref: string, total: number) =>
  (
    first(
      await s.as(worker, "SELECT app.record_payment('memory', $1, 'refunded', $2) AS r", [
        ref,
        total,
      ]),
    ).r as { result: string }
  ).result;
const dispute = async (s: Scenario, ref: string, id: string, status: string, cents: number) =>
  (
    first(
      await s.as(worker, "SELECT app.record_dispute('memory', $1, $2, $3, $4, now()) AS r", [
        ref,
        id,
        status,
        cents,
      ]),
    ).r as { result: string }
  ).result;
const succeed = (s: Scenario, ref: string, cents: number) =>
  s.as(worker, "SELECT app.record_payment('memory', $1, 'succeeded', $2) AS r", [ref, cents]);

/** INV-0002 (Crumb & Copper, sent), with a payment page `ref`. */
const invoice = async (s: Scenario, ref: string, paid = true) => {
  const [inv] = await s.admin<{ id: string; total: number }>(
    `SELECT i.id, i.total_cents AS total FROM invoices i JOIN organizations o ON o.id = i.org_id
      WHERE o.slug = $1 AND i.number = 'INV-0002'`,
    [B],
  );
  first(
    await s.as(milo, "SELECT app.add_payment('invoice', $1, 'memory', $2, $3, 'u')", [
      inv!.id,
      ref,
      inv!.total,
    ]),
  );
  if (paid) first(await succeed(s, ref, inv!.total));
  const now = async () =>
    (
      await s.admin(
        "SELECT status, amount_paid_cents AS paid, refunded_cents AS refunded FROM invoices WHERE id = $1",
        [inv!.id],
      )
    )[0];
  return { ...inv!, now };
};

describe("refunds", () => {
  it("a part refund shows and keeps the invoice paid; the rest reopens it", async () => {
    await scenario(async (s) => {
      const inv = await invoice(s, "r1");
      expect(await refund(s, "r1", 500)).toBe("recorded");
      expect(await inv.now()).toEqual({ status: "paid", paid: inv.total, refunded: 500 });
      // Totals so far, so a repeat or a late smaller one changes nothing.
      expect(await refund(s, "r1", 500)).toBe("already_recorded");
      expect(await refund(s, "r1", 700)).toBe("recorded");
      expect(await refund(s, "r1", 500)).toBe("already_recorded");
      expect(await inv.now()).toEqual({ status: "paid", paid: inv.total, refunded: 700 });
      expect(await refund(s, "r1", inv.total)).toBe("recorded");
      expect(await inv.now()).toEqual({ status: "sent", paid: 0, refunded: 0 });
      // Paid again: nothing of the new payment came back.
      const again = await invoice(s, "r2");
      expect(await again.now()).toEqual({ status: "paid", paid: inv.total, refunded: 0 });
    });
  });

  it("before the payment itself is recorded, asks for the refund again", async () => {
    await scenario(async (s) => {
      const inv = await invoice(s, "r1", false);
      expect(await refund(s, "r1", inv.total)).toBe("retry_later");
      expect(await refund(s, "nobody", 100)).toBe("unknown_payment");
      expect(await inv.now()).toMatchObject({ status: "sent", paid: 0 });
    });
  });

  it("a refunded Proof & Batter invoice is open again, and never late because of it", async () => {
    await scenario(async (s) => {
      const [b] = await s.admin<{ id: string; total: number }>(
        "SELECT id, total_cents AS total FROM billing_invoices WHERE number ~ '-0003$'",
      );
      first(
        await s.as(owner, "SELECT app.add_payment('billing', $1, 'memory', 'pb', $2, 'u')", [
          b!.id,
          b!.total,
        ]),
      );
      first(await succeed(s, "pb", b!.total));
      const now = async () =>
        (
          await s.admin(
            `SELECT b.status, b.refunded_cents AS refunded, b.due_on >= app.today() + 7 AS week,
                    r.status AS record, r.days_late AS late
             FROM billing_invoices b JOIN payment_records r ON r.billing_invoice_id = b.id WHERE b.id = $1`,
            [b!.id],
          )
        )[0];
      expect(await refund(s, "pb", 1000)).toBe("recorded");
      expect(await now()).toMatchObject({ status: "paid", refunded: 1000, record: "paid" });
      expect(await refund(s, "pb", b!.total)).toBe("recorded");
      expect(await now()).toEqual({
        status: "open",
        refunded: 0,
        week: true,
        record: "open",
        late: null,
      });
    });
  });

  it("only the worker records refunds and disputes", async () => {
    await scenario(async (s) => {
      await invoice(s, "r1");
      expect(
        code(await s.as(bea, "SELECT app.record_payment('memory', 'r1', 'refunded', 1)")),
      ).toBe("PB403");
      expect(
        code(await s.as(bea, "SELECT app.record_dispute('memory', 'r1', 'd', 'lost', 1, NULL)")),
      ).toBe("PB403");
      expect(code(await s.as(bea, "SELECT app.record_refund('memory', 'r1', 1)"))).toBe("42501");
      expect(code(await s.as(bea, "UPDATE payments SET refunded_cents = 1"))).toBe("42501");
    });
  });
});

describe("disputes", () => {
  it("won: the flag clears and the money stays", async () => {
    await scenario(async (s) => {
      const inv = await invoice(s, "d1");
      expect(await dispute(s, "d1", "dp1", "open", inv.total)).toBe("recorded");
      expect(await inv.now()).toEqual({ status: "paid", paid: inv.total, refunded: 0 });
      expect(await dispute(s, "d1", "dp1", "won", inv.total)).toBe("recorded");
      // An old "opened" arriving late doesn't bring it back.
      expect(await dispute(s, "d1", "dp1", "open", inv.total)).toBe("already_recorded");
      expect(await inv.now()).toEqual({ status: "paid", paid: inv.total, refunded: 0 });
      const jobs = await s.admin(
        "SELECT payload ->> 'stage' AS stage FROM jobs WHERE kind = 'dispute.notice' ORDER BY id",
      );
      expect(jobs).toEqual([{ stage: "open" }, { stage: "won" }]);
    });
  });

  it("lost: part shows as refunded; all of it reopens the invoice", async () => {
    await scenario(async (s) => {
      const inv = await invoice(s, "d1");
      expect(await refund(s, "d1", 300)).toBe("recorded");
      expect(await dispute(s, "d1", "dp1", "lost", 400)).toBe("recorded");
      expect(await inv.now()).toEqual({ status: "paid", paid: inv.total, refunded: 700 });
      expect(await refund(s, "d1", inv.total - 400)).toBe("recorded");
      expect(await inv.now()).toEqual({ status: "sent", paid: 0, refunded: 0 });
    });
  });

  it("the email's details name the invoice, never the customer", async () => {
    await scenario(async (s) => {
      const inv = await invoice(s, "d1");
      await dispute(s, "d1", "dp1", "open", inv.total);
      const [p] = await s.admin<{ id: string }>(
        "SELECT id FROM payments WHERE provider_ref = 'd1'",
      );
      const out = first(await s.as(worker, "SELECT app.dispute_details($1) AS d", [p!.id]));
      expect(out.d).toMatchObject({ purpose: "invoice", status: "open", number: "INV-0002" });
      expect(JSON.stringify(out.d)).not.toMatch(/cam/i);
    });
  });
});

describe("disconnecting", () => {
  const account = async (s: Scenario) =>
    (
      await s.admin(
        `SELECT a.status, a.charges_enabled AS on, a.disconnect_reason AS why, a.disconnected_at IS NOT NULL AS dated
         FROM processor_accounts a JOIN organizations o ON o.id = a.org_id WHERE o.slug = $1`,
        [B],
      )
    )[0];
  const closing = (s: Scenario) =>
    s.admin("SELECT payload FROM jobs WHERE kind = 'payments.close'");

  it("by the owner: dated, closed, and connecting again clears it", async () => {
    await scenario(async (s) => {
      await invoice(s, "open1", false);
      first(
        await s.as(bea, "UPDATE processor_accounts SET status = 'disconnected' RETURNING org_id"),
      );
      expect(await account(s)).toEqual({
        status: "disconnected",
        on: false,
        why: "owner",
        dated: true,
      });
      expect(await closing(s)).toEqual([
        { payload: { provider: "memory", account: "acct_memory_crumb" } },
      ]);
      expect(
        first(
          await s.as(worker, "SELECT app.payments_to_close($1, 'memory') AS r", [await s.orgId(B)]),
        ),
      ).toEqual({ r: [{ kind: "payment", ref: "open1" }] });
      first(await s.as(bea, "UPDATE processor_accounts SET status = 'pending' RETURNING org_id"));
      expect(await account(s)).toMatchObject({ status: "pending", why: null, dated: false });
    });
  });

  it("at the processor, and when the organization is archived", async () => {
    await scenario(async (s) => {
      first(await s.as(worker, "SELECT app.processor_disconnected('memory', 'acct_memory_crumb')"));
      expect(await account(s)).toMatchObject({ status: "disconnected", why: "processor" });
      expect(
        code(await s.as(bea, "SELECT app.processor_disconnected('memory', 'acct_memory_crumb')")),
      ).toBe("PB403");
    });
    await scenario(async (s) => {
      await s.admin("UPDATE organizations SET status = 'archived' WHERE slug = $1", [B]);
      expect(await account(s)).toMatchObject({ status: "disconnected", why: "offboarded" });
      expect(await closing(s)).toHaveLength(1);
    });
  });
});
