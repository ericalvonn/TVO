/**
 * Pricing (2026-12-27) through the API: the studio's catalog and quote floor,
 * proposals the owner approves, prepaid hours with their 75/90/100% emails,
 * and wages that no client-facing response carries.
 * Seed: Bayou Youth (Foundation) has a paid 10-hour Virtual Assistant block
 * with 210 minutes used, a graphics extra and the DEA upgrade waiting for Olu.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PORTAL, harness, signedIn, type Harness } from "./harness.js";
import { zipEntries } from "./unzip.js";

type B = Awaited<ReturnType<typeof signedIn>>;
let h: Harness;
let avery: B, olu: B, bea: B, milo: B, cam: B;

const BY = "bayou-youth";
const CC = "crumb-and-copper";
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
const runJobs = () => h.app.worker.runOnce();

beforeAll(async () => {
  h = await harness();
  avery = await signedIn(h, "avery.admin@proofandbatter.example");
  olu = await signedIn(h, "olu.owner@bayouyouth.example.org");
  bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
  milo = await signedIn(h, "milo.manager@crumbandcopper.example.com");
  cam = await signedIn(h, "cam.customer@crumbandcopper.example.com", PORTAL);
});
afterAll(() => h.close());

interface Plan {
  code: string;
  monthlyPriceCents: number;
  priceIsQuote: boolean;
  quoteFloorCents: number | null;
  allowedTerms: string[];
  overageCentsPerHour: number;
  annualDiscountPercent: number;
  includes: { productCode: string; rule: string; priceCents: number }[];
}

describe("the studio's billing view", () => {
  it("shows the approved plans, their terms and inclusions, and Partner's quote floor", async () => {
    const r = await avery.get(`/api/studio/orgs/${BY}/billing`);
    expect(r.status).toBe(200);
    const plans = r.json.plans as Plan[];
    expect(plans.map((p) => [p.code, p.monthlyPriceCents])).toEqual([
      ["site_care", 20_000],
      ["launch", 39_700],
      ["foundation", 69_700],
      ["growth", 99_700],
      ["managed", 179_700],
      ["partner", 0],
    ]);
    const partner = plans.find((p) => p.code === "partner")!;
    expect(partner).toMatchObject({ priceIsQuote: true, quoteFloorCents: 350_000 });
    expect(plans.find((p) => p.code === "launch")!.allowedTerms).toEqual(["12_month"]);
    for (const p of plans)
      expect(p).toMatchObject({ overageCentsPerHour: 12_500, annualDiscountPercent: 10 });
    expect(plans.find((p) => p.code === "foundation")!.includes).toEqual(
      expect.arrayContaining([
        { productCode: "dva", rule: "included", priceCents: 0 },
        { productCode: "dea", rule: "upgrade", priceCents: 10_000 },
      ]),
    );
    // The retired coupon isn't offered; the unbuilt tool add-ons aren't in the catalog.
    expect(r.json.coupons).toEqual([]);
    const codes = (r.json.catalog as { code: string }[]).map((p) => p.code);
    expect(codes).toContain("va_hours");
    expect(codes).not.toContain("tool_projects");
    // Bayou's own products and hours.
    expect(r.json.hours).toEqual([
      expect.objectContaining({
        kind: "block",
        productCode: "va_hours",
        purchasedMinutes: 600,
        usedMinutes: 210,
      }),
    ]);
  });

  it("refuses a Partner quote below the floor", async () => {
    // Bea's Crumb & Copper is on Growth; moving to Partner needs a quote of $3,500 or more.
    const low = await avery.patch(`/api/studio/orgs/${CC}/subscription`, {
      planCode: "partner",
      listPriceCents: 200_000,
    });
    expect(low.status).toBe(422);
    expect(low.json.error).toBe("below_quote_floor");
  });

  it("refuses the retired coupon on a subscription that doesn't have it", async () => {
    const r = await avery.patch(`/api/studio/orgs/${CC}/subscription`, {
      couponCode: "NONPROFIT10",
    });
    expect(r.status).toBe(422);
    expect(r.json.error).toBe("coupon_unavailable");
  });
});

describe("proposals and approvals", () => {
  it("the owner sees what's proposed, with the agreed price and no internal rates", async () => {
    const r = await olu.get(`/api/orgs/${BY}/billing`);
    expect(r.status).toBe(200);
    const proposed = (
      r.json.products as { productCode: string; status: string; priceCents: number }[]
    ).filter((p) => p.status === "proposed");
    expect(proposed.map((p) => [p.productCode, p.priceCents]).sort()).toEqual([
      ["dea", 10_000],
      ["graphics_4", 15_000],
    ]);
    const briefing = await olu.get(`/api/orgs/${BY}/briefing`);
    expect(briefing.json.decisions.map((d: { kind: string }) => d.kind)).toContain(
      "approve_product",
    );
  });

  it("only the studio proposes, and only the owner answers", async () => {
    expect((await olu.post(`/api/studio/orgs/${BY}/products`, { productCode: "dva" })).status).toBe(
      403,
    );
    const made = await avery.post(`/api/studio/orgs/${CC}/products`, {
      productCode: "strategy_session",
    });
    expect(made.status).toBe(201);
    // Milo is a manager: not his decision. Olu is in another organization.
    expect(
      (
        await milo.post(`/api/orgs/${CC}/billing/products/${made.json.id}/answer`, {
          approve: true,
        })
      ).status,
    ).toBe(403);
    expect(
      (await olu.post(`/api/orgs/${CC}/billing/products/${made.json.id}/answer`, { approve: true }))
        .status,
    ).toBe(404);
    expect(
      (
        await avery.post(`/api/orgs/${CC}/billing/products/${made.json.id}/answer`, {
          approve: true,
        })
      ).status,
    ).toBe(403);
    const ok = await bea.post(`/api/orgs/${CC}/billing/products/${made.json.id}/answer`, {
      approve: true,
    });
    expect(ok.status).toBe(200);
    expect(ok.json).toMatchObject({ status: "approved" });
    const again = await bea.post(`/api/orgs/${CC}/billing/products/${made.json.id}/answer`, {
      approve: true,
    });
    expect(again.status).toBe(409);
  });

  it("checks the studio's price against the product's range and minimums", async () => {
    const out = await avery.post(`/api/studio/orgs/${CC}/products`, {
      productCode: "graphics_8",
      priceCents: 40_000,
    });
    expect([out.status, out.json.error]).toEqual([422, "price_out_of_range"]);
    const tool = await avery.post(`/api/studio/orgs/${CC}/products`, {
      productCode: "tool_booking",
      priceCents: 5_000,
      setupCents: 25_000,
    });
    expect([tool.status, tool.json.error]).toEqual([422, "below_minimum"]);
    const unbuilt = await avery.post(`/api/studio/orgs/${CC}/products`, {
      productCode: "tool_memberships",
      priceCents: 9_900,
      setupCents: 25_000,
    });
    expect([unbuilt.status, unbuilt.json.error]).toEqual([422, "product_not_available"]);
  });
});

describe("prepaid hours", () => {
  it("are logged apart from plan hours, stop at zero, and email the owner at 75, 90 and 100%", async () => {
    const plan = (await olu.get(`/api/orgs/${BY}/briefing`)).json.studio;
    h.email.clear();
    const log = (minutes: number) =>
      avery.post(`/api/studio/orgs/${BY}/product-time`, {
        productCode: "va_hours",
        minutes,
        workDate: today(),
        description: "Volunteer phone tree",
      });
    expect((await log(240)).json).toMatchObject({ remainingMinutes: 150 });
    await runJobs();
    const alerts = () =>
      h.email.outbox.filter(
        (m) => m.to === "olu.owner@bayouyouth.example.org" && /hours used/.test(m.subject),
      );
    expect(alerts().map((m) => m.subject)).toEqual([
      "Virtual Assistant hours: 75% of your hours used",
    ]);
    const over = await log(151);
    expect([over.status, over.json.error]).toEqual([409, "hours_exhausted"]);
    expect((await log(150)).status).toBe(201);
    await runJobs();
    expect(alerts().map((m) => m.subject)).toEqual([
      "Virtual Assistant hours: 75% of your hours used",
      "Virtual Assistant hours: 90% of your hours used",
      "Virtual Assistant hours: all hours used",
    ]);
    // Plan hours didn't move.
    expect((await olu.get(`/api/orgs/${BY}/briefing`)).json.studio).toEqual(plan);
    // Clients don't log time.
    expect(
      (
        await olu.post(`/api/studio/orgs/${BY}/product-time`, {
          productCode: "va_hours",
          minutes: 5,
          workDate: today(),
          description: "x",
        })
      ).status,
    ).toBe(403);
  });

  it("more can be bought as single hours once a block has been bought", async () => {
    const one = await avery.post(`/api/studio/orgs/${BY}/products`, {
      productCode: "va_hours",
      hours: 1,
    });
    expect(one.status).toBe(201);
    const answer = await olu.post(`/api/orgs/${BY}/billing/products/${one.json.id}/answer`, {
      approve: true,
    });
    expect(answer.json).toMatchObject({ status: "approved" });
    const billing = (await olu.get(`/api/orgs/${BY}/billing`)).json;
    const inv = (billing.invoices as { id: string; totalCents: number; kind: string }[]).find(
      (i) => i.id === answer.json.invoiceId,
    );
    expect(inv).toMatchObject({ kind: "addon", totalCents: 3_500 });
  });
});

describe("internal rates never reach a client", () => {
  it("no client-facing response carries wages or the Partner floor", async () => {
    const bodies: string[] = [];
    for (const [who, path] of [
      [olu, `/api/orgs/${BY}`],
      [olu, `/api/orgs/${BY}/billing`],
      [olu, `/api/orgs/${BY}/briefing`],
      [olu, `/api/orgs/${BY}/studio-work`],
      [bea, `/api/orgs/${CC}`],
      [bea, `/api/orgs/${CC}/billing`],
      [milo, `/api/orgs/${CC}/briefing`],
    ] as const) {
      const r = await who.get(path);
      expect(r.status, path).toBe(200);
      bodies.push(JSON.stringify(r.json));
    }
    const exp = await olu.get(`/api/orgs/${BY}/export`);
    expect(exp.status).toBe(200);
    for (const [name, data] of Object.entries(zipEntries(exp.body))) {
      if (name.endsWith(".json") || name.endsWith(".csv")) bodies.push(data.toString());
    }
    for (const b of bodies) {
      expect(b).not.toMatch(/wage|quote_?floor|quoteFloor|overhead|350000|studio_internal_rates/i);
    }
    // The portal: Cam sees nothing of Proof & Batter's prices.
    const portal = await cam.get(`/api/portal/${CC}/money`);
    expect(portal.status).toBe(200);
    expect(JSON.stringify(portal.json ?? "")).not.toMatch(/wage|quote_?floor|overhead|350000/i);
  });
});
