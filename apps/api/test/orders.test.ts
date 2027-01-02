/**
 * Orders from Proof & Batter through the HTTP API: a manager asks, the studio is
 * emailed and sends a price, the owner approves it, pays, and the studio starts.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import freshDatabase from "./global-setup.js";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

let h: Harness;
let studio: Browser, owner: Browser, manager: Browser, staff: Browser, other: Browser;
const NS = "northside-neighbors";
const path = `/api/orgs/${NS}/orders`;
const OWNER = "olivia.owner@northside.example.org";

beforeAll(async () => {
  await freshDatabase();
  h = await harness();
  studio = await signedIn(h, "avery.admin@proofandbatter.example");
  owner = await signedIn(h, OWNER);
  manager = await signedIn(h, "marcus.manager@northside.example.org");
  staff = await signedIn(h, "sam.staff@northside.example.org");
  other = await signedIn(h, "bea.owner@crumbandcopper.example.com");
});
afterAll(async () => {
  await h.close();
  await freshDatabase();
});

const find = async (id: string) =>
  (await owner.get(path)).json.orders.find((o: { id: string }) => o.id === id);

describe("orders from Proof & Batter", () => {
  it("lists the price list's one-time pieces and the next plan up", async () => {
    const r = await owner.get(path);
    expect(r.status).toBe(200);
    expect(r.json.canApprove).toBe(true);
    const by = (c: string) => r.json.pieces.find((p: { code: string }) => p.code === c);
    expect(by("graphics_4")).toMatchObject({ lowCents: 10000, highCents: 17500 });
    expect(by("landing_page")).toMatchObject({ lowCents: 55000, highCents: null });
    expect(by("va_hours")).toMatchObject({
      name: "5 virtual assistant hours",
      lowCents: 17500,
      highCents: 17500,
    });
    for (const c of ["branding_print", "dva", "content_scheduling", "tool_crm"])
      expect(by(c), c).toBeUndefined();
    // The studio's own numbers never travel.
    expect(JSON.stringify(r.json)).not.toMatch(/wage|floor|overhead/i);
    expect((await manager.get(path)).json.canApprove).toBe(false);
    expect((await staff.get(path)).status).toBe(403);
    expect((await other.get(path)).status).toBe(404);
  });

  it("goes from a request to a paid order", async () => {
    h.email.clear();
    expect((await manager.post(path, { kind: "partial_upgrade", productCodes: [] })).status).toBe(
      422,
    );
    const made = await manager.post(path, {
      kind: "merchandise",
      merchType: "shirts",
      quantity: 40,
      details: "Black, logo on the front",
    });
    expect(made.status).toBe(201);
    const id = made.json.id as string;
    await h.app.worker.runOnce();
    expect(h.email.lastTo("avery.admin@proofandbatter.example")?.subject).toMatch(
      /^New order from Northside/,
    );

    const art = await manager.upload(
      `${path}/${id}/artwork?name=logo.png`,
      Buffer.from("fake png"),
      "image/png",
    );
    expect(art.status).toBe(201);
    expect((await studio.get(`/api/studio/orders/${id}/artwork`)).json.url).toContain(
      "name=logo.png",
    );
    expect((await owner.get("/api/studio/orders")).status).toBe(403);

    expect((await studio.post(`/api/studio/orders/${id}/price`, { priceCents: 0 })).status).toBe(
      422,
    );
    expect(
      (await studio.post(`/api/studio/orders/${id}/price`, { priceCents: 48000, note: "Cotton" }))
        .status,
    ).toBe(200);
    await h.app.worker.runOnce();
    const mail = h.email.lastTo(OWNER);
    expect(mail?.subject).toBe("Your price is ready: $480.00");
    expect(mail?.text).toContain(`/w/${NS}/orders`);
    expect((await owner.get(`/api/orgs/${NS}/counts`)).json.orders).toBe(1);
    expect((await manager.get(`/api/orgs/${NS}/counts`)).json.orders).toBe(0);
    expect(
      (await owner.get(`/api/orgs/${NS}/briefing`)).json.decisions.find(
        (d: { kind: string }) => d.kind === "approve_order",
      ),
    ).toMatchObject({ title: "Your price is ready: $480.00", href: "orders" });

    const say = (b: Browser, priceCents: number) =>
      b.post(`${path}/${id}/answer`, { approve: true, priceCents });
    expect((await say(manager, 48000)).status).toBe(403);
    expect((await say(studio, 48000)).status).toBe(403);
    expect((await say(owner, 100)).json.error).toBe("price_changed");
    const ok = await say(owner, 48000);
    expect(ok.json.status).toBe("approved");
    expect(await find(id)).toMatchObject({
      status: "approved",
      paid: false,
      artworkName: "logo.png",
    });
    const bill = (await owner.get(`/api/orgs/${NS}/billing`)).json.invoices.find(
      (i: { id: string }) => i.id === ok.json.invoiceId,
    );
    expect(bill).toMatchObject({ totalCents: 48000, status: "open" });
    expect(bill.lines[0].description).toBe("Merchandise: 40 shirts");

    const start = () => studio.post(`/api/studio/orders/${id}/status`, { status: "in_progress" });
    expect((await start()).json.error).toBe("order_not_paid");
    await h.admin.query(
      "UPDATE billing_invoices SET status = 'paid', paid_on = app.today(), paid_at = now() WHERE id = $1",
      [ok.json.invoiceId],
    );
    expect((await start()).status).toBe(200);
    expect(await find(id)).toMatchObject({ status: "in_progress", paid: true });
  });

  it("doesn't email a price that was taken back, and lets them cancel", async () => {
    const id = (await owner.post(path, { kind: "full_upgrade" })).json.id as string;
    expect((await find(id)).title).toMatch(/^Full upgrade, one time: everything in /);
    await h.app.worker.runOnce();
    h.email.clear();
    const no = await studio.post(`/api/studio/orders/${id}/status`, {
      status: "declined",
      reason: "Let's talk first",
    });
    expect(no.json).toEqual({ updated: true });
    await h.app.worker.runOnce();
    expect(h.email.lastTo(OWNER)).toBeUndefined();
    expect((await owner.post(`${path}/${id}/cancel`, {})).json).toMatchObject({
      error: "order_closed",
    });
  });
});

describe("money received", () => {
  it("comes by month and by year, for owners and managers", async () => {
    const get = (b: Browser, by: string) => b.get(`/api/orgs/${NS}/received?by=${by}`);
    expect((await get(owner, "month")).json.periods).toHaveLength(6);
    expect((await get(manager, "year")).json.periods).toHaveLength(4);
    expect((await get(staff, "month")).status).toBe(403);
    expect((await get(owner, "week")).status).toBe(422);
  });
});
