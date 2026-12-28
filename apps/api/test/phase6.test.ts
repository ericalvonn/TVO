/**
 * Phase 6 through the HTTP API. Done when plan changes switch modules
 * automatically, and an invoice is paid and recorded:
 *  - The studio moves Crumb & Copper from Growth to Foundation: The Proof Room
 *    switches off; moving back switches it on again.
 *  - Crumb & Copper invoices a customer, sends it (the customer gets a signed
 *    link by email), the customer pays through the processor, and only the
 *    processor's signed webhook marks it paid and sends the receipt.
 * Also: who may see and change what, Proof & Batter's own invoices paid by an
 * owner, the payment account, gifts through the widget (one-time and
 * monthly), the portal, and the stand-in checkout page.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Browser, PORTAL, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let avery: B, bea: B, milo: B, sky: B, cam: B, olivia: B, marcus: B, maria: B;

const CC = "crumb-and-copper";
const NS = "northside-neighbors";
const runJobs = () => h.app.worker.runOnce();
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const payId = (url: string) => new URL(url).pathname.split("/").pop()!;
const webhook = (b: Browser, body: string, signature = "valid") =>
  b.request(
    "POST",
    "/api/webhooks/payments",
    undefined,
    { body, contentType: "application/json" },
    {
      "x-memory-signature": signature,
    },
  );
const contactId = async (org: string, email: string) =>
  (
    await h.admin.query(
      `SELECT c.id FROM contacts c JOIN organizations o ON o.id = c.org_id
        WHERE o.slug = $1 AND c.email = $2 AND c.merged_into IS NULL`,
      [org, email],
    )
  ).rows[0]!.id as string;

beforeAll(async () => {
  h = await harness();
  avery = await signedIn(h, "avery.admin@proofandbatter.example");
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  milo = await signedIn(h, "milo.manager@crumbandcopper.example.com");
  sky = await signedIn(h, "sky.staff@crumbandcopper.example.com");
  cam = await signedIn(h, "cam.customer@crumbandcopper.example.com", PORTAL);
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
  marcus = await signedIn(h, "marcus.manager@northside.example.org");
  maria = await signedIn(h, "maria.member@northside.example.org", PORTAL);
});
afterAll(() => h.close());

describe("plan changes switch modules", () => {
  it("only studio admins change a plan", async () => {
    expect(
      (await bea.patch(`/api/studio/orgs/${CC}/subscription`, { planCode: "foundation" })).status,
    ).toBe(403);
    expect((await bea.get(`/api/studio/orgs/${CC}/billing`)).status).toBe(403);
  });

  it("moving to Foundation switches The Proof Room off, and back on", async () => {
    expect((await bea.get(`/api/ws/${CC}/proof`)).status).toBe(200);
    const down = await avery.patch(`/api/studio/orgs/${CC}/subscription`, {
      planCode: "foundation",
      listPriceCents: 39700,
    });
    expect(down.status).toBe(200);
    expect(down.json.subscription).toMatchObject({ planCode: "foundation", listPriceCents: 39700 });
    const off = await bea.get(`/api/ws/${CC}/proof`);
    expect(off.status).toBeGreaterThanOrEqual(403);
    const { rows } = await h.admin.query("SELECT plan_code FROM organizations WHERE slug = $1", [
      CC,
    ]);
    expect(rows[0].plan_code).toBe("foundation");
    const audit = await h.admin.query(
      `SELECT 1 FROM audit_log a JOIN organizations o ON o.id = a.org_id
        WHERE o.slug = $1 AND a.action = 'subscription.plan_changed'`,
      [CC],
    );
    expect(audit.rowCount).toBeGreaterThan(0);

    const up = await avery.patch(`/api/studio/orgs/${CC}/subscription`, {
      planCode: "growth",
      listPriceCents: 69700,
    });
    expect(up.status).toBe(200);
    expect((await bea.get(`/api/ws/${CC}/proof`)).status).toBe(200);
  });

  it("the plan follows the subscription: the old plan switch refuses", async () => {
    const r = await avery.patch(`/api/studio/orgs/${CC}`, { planCode: "foundation" });
    expect(r.status).toBe(409);
    expect(r.json.error).toBe("plan_follows_subscription");
  });

  it("the studio sees prices, coupons and the cancellation balance", async () => {
    const r = await avery.get(`/api/studio/orgs/${NS}/billing`);
    expect(r.status).toBe(200);
    expect(r.json.subscription).toMatchObject({
      planCode: "growth",
      term: "12_month",
      couponCode: "NONPROFIT10",
    });
    expect(r.json.subscription.price.monthlyCents).toBe(53730);
    expect(r.json.subscription.balanceIfCancelledCents).toBeGreaterThan(0);
    // NONPROFIT10 was retired for new subscriptions on 2026-12-27: Northside keeps it
    // (above), but it is no longer offered.
    expect(r.json.coupons.map((c: { code: string }) => c.code)).not.toContain("NONPROFIT10");
    expect(r.json.invoices.length).toBeGreaterThanOrEqual(3);
  });

  it("overage needs written approval", async () => {
    const line = { description: "Extra studio time (2 hours)", quantity: 2, unitCents: 10000 };
    const no = await avery.post(`/api/studio/orgs/${NS}/billing-invoices`, {
      kind: "overage",
      dueOn: today(),
      lines: [line],
    });
    expect(no.status).toBe(422);
    const yes = await avery.post(`/api/studio/orgs/${NS}/billing-invoices`, {
      kind: "overage",
      dueOn: today(),
      lines: [line],
      approvedInWriting: true,
    });
    expect(yes.status).toBe(201);
    const v = await avery.post(`/api/studio/orgs/${NS}/billing-invoices/${yes.json.id}/void`, {
      reason: "Entered by mistake",
    });
    expect(v.status).toBe(200);
  });
});

describe("Proof & Batter's invoices, for the owner", () => {
  it("owners see and pay them; managers can't", async () => {
    expect((await marcus.get(`/api/orgs/${NS}/billing`)).status).toBe(403);
    expect((await bea.get(`/api/orgs/${NS}/billing`)).status).toBe(404);
    const b = await olivia.get(`/api/orgs/${NS}/billing`);
    expect(b.status).toBe(200);
    expect(b.json.subscription.price).toBeTruthy();
    const open = b.json.invoices.find(
      (i: { status: string; kind: string }) => i.status === "open" && i.kind === "subscription",
    );
    expect(open).toBeTruthy();

    const pay = await olivia.post(`/api/orgs/${NS}/billing/invoices/${open.id}/pay`);
    expect(pay.status).toBe(200);
    // Asking again reuses the open link.
    expect((await olivia.post(`/api/orgs/${NS}/billing/invoices/${open.id}/pay`)).json.url).toBe(
      pay.json.url,
    );

    h.email.clear();
    const w = await webhook(olivia, h.payments.complete(payId(pay.json.url)));
    expect(w.status).toBe(200);
    expect(w.json.result).toBe("recorded");
    const after = await olivia.get(`/api/orgs/${NS}/billing`);
    const paid = after.json.invoices.find((i: { id: string }) => i.id === open.id);
    expect(paid.status).toBe("paid");
    expect(paid.paidOn).toBe(today());
    const rec = await h.admin.query(
      "SELECT status FROM payment_records WHERE billing_invoice_id = $1",
      [open.id],
    );
    expect(rec.rows[0].status).toBe("paid");
    await runJobs();
    expect(
      h.email.outbox.some(
        (m) => m.to === "olivia.owner@northside.example.org" && m.subject.includes(open.number),
      ),
    ).toBe(true);
  });
});

describe("an invoice is paid and recorded", () => {
  let invoiceId = "";
  let link = "";

  it("staff can't make invoices; other organizations can't see them", async () => {
    expect((await sky.get(`/api/ws/${CC}/invoices`)).status).toBe(403);
    expect((await olivia.get(`/api/ws/${CC}/invoices`)).status).toBe(404);
  });

  it("a manager drafts and sends an invoice; the customer gets a signed link", async () => {
    const contact = await contactId(CC, "cam.customer@crumbandcopper.example.com");
    const d = await milo.post(`/api/ws/${CC}/invoices`, {
      contactId: contact,
      title: "Wedding cake tasting",
      discountPercent: 10,
      dueOn: today(),
      lines: [
        { description: "Tasting for two", quantity: 1, unitCents: 7500 },
        { description: "Extra flavors", quantity: 2, unitCents: 2500 },
      ],
    });
    expect(d.status).toBe(201);
    expect(d.json).toMatchObject({
      status: "draft",
      subtotalCents: 12500,
      discountCents: 1250,
      totalCents: 11250,
    });
    expect(d.json.customerLink).toBeNull();
    invoiceId = d.json.id;

    const p = await milo.patch(`/api/ws/${CC}/invoices/${invoiceId}`, { memo: "Thank you!" });
    expect(p.status).toBe(200);
    expect(p.json.memo).toBe("Thank you!");

    h.email.clear();
    const s = await milo.post(`/api/ws/${CC}/invoices/${invoiceId}/send`);
    expect(s.status).toBe(200);
    expect(s.json.number).toMatch(/^INV-/);
    link = s.json.customerLink;
    expect(link.startsWith(`${PORTAL}/${CC}/invoice/`)).toBe(true);
    const mail = h.email.lastTo("cam.customer@crumbandcopper.example.com")!;
    expect(mail.subject).toContain(s.json.number);
    expect(mail.text).toContain(link);

    // Sent invoices are locked.
    expect((await milo.patch(`/api/ws/${CC}/invoices/${invoiceId}`, { memo: "x" })).status).toBe(
      409,
    );
    expect((await milo.del(`/api/ws/${CC}/invoices/${invoiceId}`)).status).toBe(409);
  });

  it("the signed link shows the invoice to anyone holding it, and nothing else", async () => {
    const anon = new Browser(h, PORTAL);
    const token = link.split("/").pop()!;
    const v = await anon.get(`/api/public/invoices/${token}`);
    expect(v.status).toBe(200);
    expect(v.json).toMatchObject({
      title: "Wedding cake tasting",
      totalCents: 11250,
      canPay: true,
      status: "sent",
    });
    expect(v.json.customerEmail).toBeUndefined();
    expect(v.json.orgId).toBeUndefined();
    const forged = token.slice(0, -2) + (token.endsWith("AA") ? "BB" : "AA");
    expect((await anon.get(`/api/public/invoices/${forged}`)).status).toBe(404);
  });

  it("the customer pays; only the processor's signed webhook marks it paid", async () => {
    const anon = new Browser(h, PORTAL);
    const token = link.split("/").pop()!;
    const pay = await anon.post(`/api/public/invoices/${token}/pay`);
    expect(pay.status).toBe(200);
    const body = h.payments.complete(payId(pay.json.url));

    expect((await webhook(anon, body, "forged")).status).toBe(401);
    expect((await milo.get(`/api/ws/${CC}/invoices/${invoiceId}`)).json.status).toBe("sent");

    h.email.clear();
    const w = await webhook(anon, body);
    expect(w.status).toBe(200);
    expect(w.json.result).toBe("recorded");
    // The processor may send it twice.
    expect((await webhook(anon, body)).json.result).toBe("already_recorded");

    const i = await milo.get(`/api/ws/${CC}/invoices/${invoiceId}`);
    expect(i.json).toMatchObject({ status: "paid", amountPaidCents: 11250 });
    expect(i.json.payments).toEqual([
      expect.objectContaining({ status: "succeeded", amountCents: 11250 }),
    ]);

    await runJobs();
    const receipt = h.email.lastTo("cam.customer@crumbandcopper.example.com");
    expect(receipt?.subject).toMatch(/^Paid: INV-/);
    expect((await anon.post(`/api/public/invoices/${token}/pay`)).status).toBe(409);
  });

  it("the customer sees it in the portal", async () => {
    const r = await cam.get(`/api/portal/${CC}/money`);
    expect(r.status).toBe(200);
    const mine = r.json.invoices.find((i: { id: string }) => i.id === invoiceId);
    expect(mine).toMatchObject({ status: "paid", totalCents: 11250 });
    expect(mine.link).toBe(link);
    // Drafts never show.
    expect(r.json.invoices.every((i: { status: string }) => i.status !== "draft")).toBe(true);
    expect((await bea.get(`/api/portal/${CC}/money`)).status).toBe(404);
  });

  it("an accepted estimate becomes an invoice with a deposit", async () => {
    const list = await bea.get(`/api/ws/${CC}/invoices?kind=estimate`);
    const est = list.json.invoices.find((i: { status: string }) => i.status === "sent");
    expect(est).toBeTruthy();
    const a = await bea.post(`/api/ws/${CC}/invoices/${est.id}/answer`, { accept: true });
    expect(a.json.status).toBe("accepted");
    const c = await bea.post(`/api/ws/${CC}/invoices/${est.id}/convert`, { depositPercent: 50 });
    expect(c.status).toBe(200);
    expect(c.json.depositId).toBeTruthy();
    const dep = await bea.get(`/api/ws/${CC}/invoices/${c.json.depositId}`);
    expect(dep.json.totalCents).toBe(Math.round(est.totalCents / 2));
  });
});

describe("the payment account", () => {
  it("owners connect it; it turns on when the processor says so", async () => {
    // Bayou Youth has no account yet. The studio can't connect one without support access.
    const studio = await avery.get(`/api/orgs/bayou-youth/money`);
    expect(studio.json.canConnect).toBe(false);
    expect((await avery.post(`/api/orgs/bayou-youth/payments-account/connect`)).status).toBe(403);
    const bayou = await signedIn(h, "olu.owner@bayouyouth.example.org");
    const before = await bayou.get(`/api/orgs/bayou-youth/money`);
    expect(before.status).toBe(200);
    expect(before.json.canConnect).toBe(true);
    const c = await bayou.post(`/api/orgs/bayou-youth/payments-account/connect`);
    expect(c.json).toEqual({ url: expect.any(String) });
    const account = /onboard\/([^?]+)/.exec(c.json.url)![1]!;
    const w = await webhook(bayou, h.payments.finishOnboarding(account));
    expect(w.status).toBe(200);
    const { rows } = await h.admin.query(
      `SELECT p.status, p.charges_enabled FROM processor_accounts p JOIN organizations o ON o.id = p.org_id
        WHERE o.slug = 'bayou-youth'`,
    );
    expect(rows[0]).toMatchObject({ status: "active", charges_enabled: true });
    expect((await bayou.post(`/api/orgs/bayou-youth/payments-account/connect`)).status).toBe(409);
    expect((await bayou.post(`/api/orgs/bayou-youth/payments-account/disconnect`)).status).toBe(
      200,
    );
  });

  it("managers see where it stands but can't connect it", async () => {
    const m = await marcus.get(`/api/orgs/${NS}/money`);
    expect(m.status).toBe(200);
    expect(m.json.canConnect).toBe(false);
    expect((await marcus.post(`/api/orgs/${NS}/payments-account/connect`)).status).toBe(403);
    expect((await marcus.post(`/api/orgs/${NS}/payments-account/disconnect`)).status).toBe(403);
  });
});

describe("gifts", () => {
  it("the widget profile is public for nonprofits only", async () => {
    const anon = new Browser(h, "http://localhost:8080");
    const p = await anon.get(`/api/public/orgs/${NS}/donate`);
    expect(p.status).toBe(200);
    expect(p.json).toMatchObject({ slug: NS, accepting: true });
    expect(p.json.amounts.length).toBeGreaterThan(0);
    expect((await anon.get(`/api/public/orgs/${CC}/donate`)).status).toBe(404);
  });

  it("a one-time gift is recorded only after the webhook, then receipted", async () => {
    const anon = new Browser(h, "http://localhost:8080");
    const g = await anon.post(`/api/public/orgs/${NS}/donate`, {
      amountCents: 4000,
      name: "Robin Example",
      email: "robin.donor@example.com",
      fund: "",
    });
    expect(g.status).toBe(200);
    const listed = async () =>
      (await olivia.get(`/api/ws/${NS}/donations`)).json.gifts.filter(
        (x: { donorEmail: string }) => x.donorEmail === "robin.donor@example.com",
      );
    expect(await listed()).toEqual([]);
    h.email.clear();
    expect((await webhook(anon, h.payments.complete(payId(g.json.url)))).json.result).toBe(
      "recorded",
    );
    const [gift] = await listed();
    expect(gift).toMatchObject({ amountCents: 4000, status: "succeeded", source: "widget" });
    await runJobs();
    const r = h.email.lastTo("robin.donor@example.com");
    expect(r?.subject).toBe("Thank you for your gift to Northside Neighbors Alliance");
    expect(r?.text).toContain("No goods or services were provided");
    expect((await listed())[0].receiptSent).toBe(true);
  });

  it("a bot filling the hidden field gets nowhere", async () => {
    const anon = new Browser(h, "http://localhost:8080");
    const g = await anon.post(`/api/public/orgs/${NS}/donate`, {
      amountCents: 4000,
      name: "Bot",
      email: "bot@example.com",
      website: "http://spam.example",
    });
    expect(g.json.url).toBeNull();
  });

  it("a monthly gift starts, charges and stops", async () => {
    const anon = new Browser(h, "http://localhost:8080");
    const g = await anon.post(`/api/public/orgs/${NS}/donate`, {
      amountCents: 1500,
      name: "Kai Example",
      email: "kai.donor@example.com",
      monthly: true,
    });
    expect(g.status).toBe(200);
    const started = JSON.parse(h.payments.complete(payId(g.json.url))) as { recurringRef: string };
    expect((await webhook(anon, JSON.stringify(started))).json.result).toBe("recorded");
    const charge = (chargeRef: string) =>
      webhook(
        anon,
        JSON.stringify({
          type: "recurring.charged",
          recurringRef: started.recurringRef,
          chargeRef,
          amountCents: 1500,
        }),
      );
    expect((await charge("in_kai_1")).json.result).toBe("recorded");
    expect((await charge("in_kai_1")).json.result).toBe("already_recorded");
    const unknown = await webhook(
      anon,
      JSON.stringify({
        type: "recurring.charged",
        recurringRef: "mem_sub_nobody",
        chargeRef: "in_x",
        amountCents: 1500,
      }),
    );
    expect(unknown.status).toBe(409);

    const d = await marcus.get(`/api/ws/${NS}/donations`);
    const plan = d.json.monthly.find(
      (m: { donorEmail: string }) => m.donorEmail === "kai.donor@example.com",
    );
    expect(plan).toMatchObject({ status: "active", amountCents: 1500 });
    const stop = await marcus.post(`/api/ws/${NS}/recurring-donations/${plan.id}/stop`);
    expect(stop.status).toBe(200);
    expect(h.payments.cancelled.has(started.recurringRef)).toBe(true);
    expect((await marcus.post(`/api/ws/${NS}/recurring-donations/${plan.id}/stop`)).status).toBe(
      409,
    );
  });

  it("managers record checks; gifts stay inside the organization", async () => {
    const r = await marcus.post(`/api/ws/${NS}/donations`, {
      name: "Harbor Church",
      amountCents: 30000,
      method: "check",
      receivedOn: today(),
    });
    expect(r.status).toBe(201);
    expect((await bea.get(`/api/ws/${NS}/donations`)).status).toBe(404);
    expect((await bea.get(`/api/ws/${CC}/donations`)).status).toBe(403);
  });

  it("a donor sees their own gifts in the portal", async () => {
    const r = await maria.get(`/api/portal/${NS}/money`);
    expect(r.status).toBe(200);
    expect(r.json.gifts.length).toBeGreaterThan(0);
    expect(r.json.gifts.every((g: { amountCents: number }) => g.amountCents === 5000)).toBe(true);
  });
});

describe("the stand-in checkout page (development only)", () => {
  it("shows the amount and completes through the same path as the webhook", async () => {
    const anon = new Browser(h, "http://localhost:8080");
    const g = await anon.post(`/api/public/orgs/${NS}/donate`, {
      amountCents: 2200,
      name: "Pat Example",
      email: "pat.donor@example.com",
    });
    const id = payId(g.json.url);
    const page = await anon.get(`/api/dev/pay/${id}`);
    expect(page.status).toBe(200);
    expect(page.body.toString()).toContain("$22.00");
    const done = await anon.request("POST", `/api/dev/pay/${id}/complete`, undefined, {
      body: "",
      contentType: "application/x-www-form-urlencoded",
    });
    expect(done.status).toBe(303);
    expect(done.headers.location).toContain("/give?thanks=1");
    const n = await h.admin.query(
      "SELECT status FROM donations WHERE donor_email = 'pat.donor@example.com'",
    );
    expect(n.rows[0].status).toBe("succeeded");
  });
});
