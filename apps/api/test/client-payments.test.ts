/**
 * Phase 10 part 5 through the HTTP API: a part refund and a dispute show on the
 * invoice and its totals, the owner and the studio are emailed without the
 * customer's name, a refunded Proof & Batter invoice is due again, and
 * disconnecting closes the payment pages customers have open.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import freshDatabase from "./global-setup.js";
import { Browser, PORTAL, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
type B = Awaited<ReturnType<typeof signedIn>>;
let avery: B, bea: B, cam: B, olivia: B, marcus: B, anon: Browser;

const CC = "crumb-and-copper";
const NS = "northside-neighbors";
const BEA = "bea.owner@crumbandcopper.example.com";
const AVERY = "avery.admin@proofandbatter.example";
const payId = (url: string) => new URL(url).pathname.split("/").pop()!;
const event = (body: object | string) =>
  anon.request(
    "POST",
    "/api/webhooks/payments",
    undefined,
    {
      body: typeof body === "string" ? body : JSON.stringify(body),
      contentType: "application/json",
    },
    { "x-memory-signature": "valid" },
  );
const refund = (paymentId: string, amountCents: number) =>
  event({ type: "payment.refunded", paymentId, amountCents });
const disputed = (paymentId: string, status: string, amountCents: number, disputeRef = "du_1") =>
  event({
    type: "payment.disputed",
    paymentId,
    disputeRef,
    status,
    amountCents,
    respondBy: status === "open" ? "2027-02-03T12:00:00Z" : null,
  });
const list = async () => (await bea.get(`/api/ws/${CC}/invoices`)).json;
const sent = async () =>
  (await list()).invoices.find((i: { number: string }) => i.number === "INV-0002");
const token = async (id: string) =>
  new URL((await bea.get(`/api/ws/${CC}/invoices/${id}`)).json.customerLink).pathname
    .split("/")
    .pop()!;

beforeAll(async () => {
  await freshDatabase();
  h = await harness();
  avery = await signedIn(h, AVERY);
  bea = await signedIn(h, BEA);
  cam = await signedIn(h, "cam.customer@crumbandcopper.example.com", PORTAL);
  olivia = await signedIn(h, "olivia.owner@northside.example.org");
  marcus = await signedIn(h, "marcus.manager@northside.example.org");
  anon = new Browser(h, PORTAL);
});
afterAll(async () => {
  await h.close();
  // Every test file shares one database. This one starts from the untouched seed and
  // switches its payment accounts off, so the next file gets a fresh one too.
  await freshDatabase();
});

describe("a client's invoice", () => {
  let id: string, t: string, pay: string, total: number;

  it("shows a part refund and stays paid", async () => {
    const inv = await sent();
    ({ id, totalCents: total } = inv);
    t = await token(id);
    pay = payId((await anon.post(`/api/public/invoices/${t}/pay`)).json.url);
    // A refund that arrives first is asked for again.
    expect((await refund(pay, 500)).status).toBe(409);
    expect((await event(h.payments.complete(pay))).json.result).toBe("recorded");
    const before = (await list()).totals.paidThisMonthCents;
    expect((await refund(pay, 500)).json.result).toBe("recorded");
    expect(await sent()).toMatchObject({ status: "paid", refundedCents: 500, refunded: false });
    expect((await list()).totals.paidThisMonthCents).toBe(before - 500);
    expect((await anon.get(`/api/public/invoices/${t}`)).json).toMatchObject({
      status: "paid",
      refundedCents: 500,
    });
  });

  it("shows a dispute, and tells the owner and the studio without naming the customer", async () => {
    h.email.clear();
    expect((await disputed(pay, "open", total - 500)).json.result).toBe("recorded");
    expect(await sent()).toMatchObject({ status: "paid", disputed: true });
    const d = (await bea.get(`/api/ws/${CC}/invoices/${id}`)).json;
    expect(d.payments[0].dispute).toMatchObject({
      status: "open",
      amountCents: total - 500,
      respondBy: "2027-02-03T12:00:00.000Z",
    });
    // The customer doesn't see the word.
    const mine = (await cam.get(`/api/portal/${CC}/money`)).json.invoices.find(
      (i: { id: string }) => i.id === id,
    );
    expect(mine.disputed).toBe(false);
    await h.app.worker.runOnce();
    for (const to of [BEA, AVERY]) {
      const m = h.email.lastTo(to);
      expect(m?.subject).toMatch(/^Payment disputed: \$/);
      expect(m?.text).toContain("INV-0002");
      expect(m?.text).toContain("February 3, 2027");
      expect(m?.text).not.toMatch(/cam/i);
    }
  });

  it("a lost dispute for the rest opens it again", async () => {
    h.email.clear();
    expect((await disputed(pay, "lost", total - 500)).json.result).toBe("recorded");
    expect(await sent()).toMatchObject({
      status: "sent",
      disputed: false,
      refunded: true,
      refundedCents: 0,
      amountPaidCents: 0,
    });
    await h.app.worker.runOnce();
    expect(h.email.lastTo(BEA)?.text).toContain("The invoice is open again");
    expect((await anon.get(`/api/public/invoices/${t}`)).json.canPay).toBe(true);
  });

  it("can't be paid on an open page once payments are switched off", async () => {
    const page = payId((await anon.post(`/api/public/invoices/${t}/pay`)).json.url);
    expect((await bea.post(`/api/orgs/${CC}/payments-account/disconnect`)).status).toBe(200);
    expect((await anon.post(`/api/public/invoices/${t}/pay`)).status).toBe(409);
    await h.app.worker.runOnce();
    expect(h.payments.links.get(page)?.status).toBe("failed");
    const d = (await bea.get(`/api/ws/${CC}/invoices/${id}`)).json;
    expect(d.payments.map((p: { status: string }) => p.status)).not.toContain("pending");
    const m = (await bea.get(`/api/orgs/${CC}/money`)).json.account;
    expect(m).toMatchObject({ status: "disconnected", disconnectReason: "owner" });
    expect(m.disconnectedAt).toBeTruthy();
  });
});

describe("a Proof & Batter invoice", () => {
  it("refunded in full is due again; its dispute goes to the studio, not the client", async () => {
    const bill = async () =>
      (await olivia.get(`/api/orgs/${NS}/billing`)).json.invoices.find(
        (i: { id: string }) => i.id === id,
      );
    const all = (await olivia.get(`/api/orgs/${NS}/billing`)).json.invoices;
    const { id, totalCents } = all.find((i: { status: string }) => i.status === "open");
    const url = (await olivia.post(`/api/orgs/${NS}/billing/invoices/${id}/pay`)).json.url;
    await event(h.payments.complete(payId(url)));
    await h.app.worker.runOnce();
    h.email.clear();
    await disputed(payId(url), "open", totalCents, "du_2");
    await h.app.worker.runOnce();
    expect(h.email.lastTo(AVERY)?.subject).toMatch(/^Payment disputed/);
    expect(h.email.lastTo("olivia.owner@northside.example.org")).toBeUndefined();
    await disputed(payId(url), "won", totalCents, "du_2");
    expect(await bill()).toMatchObject({ status: "paid", disputed: false, refundedCents: 0 });
    await refund(payId(url), 100);
    expect(await bill()).toMatchObject({ status: "paid", refundedCents: 100 });
    await refund(payId(url), totalCents);
    expect(await bill()).toMatchObject({ status: "open", refunded: true, overdue: false });
    expect((await olivia.post(`/api/orgs/${NS}/billing/invoices/${id}/pay`)).json.url).not.toBe(
      url,
    );
  });
});

describe("gifts", () => {
  const give = async (email: string, monthly = false) =>
    payId(
      (
        await anon.post(`/api/public/orgs/${NS}/donate`, {
          amountCents: 4000,
          name: "Robin Example",
          email,
          monthly,
        })
      ).json.url,
    );

  it("count what was kept after a part refund", async () => {
    const pay = await give("robin.part@example.com");
    await event(h.payments.complete(pay));
    const totals = async () => (await marcus.get(`/api/ws/${NS}/donations`)).json.totals;
    const before = (await totals()).thisYearCents;
    await refund(pay, 1500);
    expect((await totals()).thisYearCents).toBe(before - 1500);
    await refund(pay, 4000);
    expect((await totals()).thisYearCents).toBe(before - 4000);
  });

  it("monthly ones can still be stopped after payments are switched off here", async () => {
    const started = JSON.parse(h.payments.complete(await give("kai.month@example.com", true)));
    await event(started);
    await event({
      type: "recurring.charged",
      recurringRef: started.recurringRef,
      chargeRef: "in_kai_month",
      amountCents: 4000,
    });
    expect((await olivia.post(`/api/orgs/${NS}/payments-account/disconnect`)).status).toBe(200);
    expect((await olivia.get(`/api/orgs/${NS}/money`)).json.account.monthlyGifts).toBeGreaterThan(
      0,
    );
    const plan = (await marcus.get(`/api/ws/${NS}/donations`)).json.monthly.find(
      (m: { donorEmail: string }) => m.donorEmail === "kai.month@example.com",
    );
    expect((await marcus.post(`/api/ws/${NS}/recurring-donations/${plan.id}/stop`)).status).toBe(
      200,
    );
    expect(h.payments.cancelled.has(started.recurringRef)).toBe(true);
  });
});

describe("a connection cut at the processor", () => {
  it("switches payments off, and connecting again starts a new account", async () => {
    const connect = async () =>
      /onboard\/([^?]+)/.exec(
        (await bea.post(`/api/orgs/${CC}/payments-account/connect`)).json.url,
      )![1]!;
    // Switched off here: the same account comes back.
    const account = await connect();
    expect(await connect()).toBe(account);
    await event(h.payments.finishOnboarding(account));
    expect((await event({ type: "account.disconnected", account })).json.result).toBe("recorded");
    expect((await avery.get(`/api/orgs/${CC}/money`)).json.account).toMatchObject({
      status: "disconnected",
      disconnectReason: "processor",
    });
    // A late update about the old account doesn't switch it on again.
    await event(h.payments.finishOnboarding(account));
    expect((await bea.get(`/api/orgs/${CC}/money`)).json.account.status).toBe("disconnected");
    expect(await connect()).not.toBe(account);
  });
});
