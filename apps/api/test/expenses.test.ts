/**
 * Expenses and receipts, planning for taxes, and the year's folder.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { currentPeriod, estimate, nextWorkday, periods } from "../src/domain/taxes.js";
import { unzip } from "../src/lib/unzip.js";
import freshDatabase from "./global-setup.js";
import { Browser, harness, signedIn, type Harness } from "./harness.js";

describe("tax periods", () => {
  it("knows when each payment is due, weekends and holidays included", () => {
    expect(periods(2026).map((p) => p.due)).toEqual([
      "2026-04-15",
      "2026-06-15",
      "2026-09-15",
      "2027-01-15",
    ]);
    // January 15, 2028 is a Saturday, and the Monday after is a holiday.
    expect(periods(2027)[3]!.due).toBe("2028-01-18");
    expect(nextWorkday(new Date("2022-04-15T00:00:00Z"))).toBe("2022-04-18");
    expect(periods(2027)[1]).toMatchObject({ from: "2027-04-01", to: "2027-05-31" });
    expect(currentPeriod("2027-01-11").key).toBe("2026-4");
    expect(currentPeriod("2027-01-16").key).toBe("2027-1");
  });
  it("estimates from profit, and never below zero", () => {
    const rates = { federal: 25, state: 5, sales: 8, taxableShare: 50 };
    expect(estimate(1_000_000, 400_000, rates)).toEqual({
      profit: 600_000,
      taxable: 500_000,
      federal: 150_000,
      state: 30_000,
      sales: 40_000,
      total: 220_000,
    });
    expect(estimate(100, 900, { ...rates, sales: 0 }).total).toBe(0);
  });
});

describe("money spent", () => {
  let h: Harness;
  let bea: Browser, sky: Browser, olivia: Browser, avery: Browser;
  const CC = "/api/orgs/crumb-and-copper";
  const NS = "/api/orgs/northside-neighbors";
  const now = () => new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const expense = (x: object = {}) => ({
    kind: "expense",
    what: "Kitchen rent",
    amountCents: 185_000,
    on: now(),
    category: "rent",
    ...x,
  });
  const JPG = (text = "") =>
    Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`\n${text}\n`)]);

  beforeAll(async () => {
    await freshDatabase();
    h = await harness();
    bea = await signedIn(h, "bea.owner@crumbandcopper.example.com");
    sky = await signedIn(h, "sky.staff@crumbandcopper.example.com");
    olivia = await signedIn(h, "olivia.owner@northside.example.org");
    avery = await signedIn(h, "avery.admin@proofandbatter.example");
  });
  afterAll(async () => {
    await h.close();
    await freshDatabase();
  });

  it("is for owners and managers of that organization", async () => {
    expect((await sky.get(`${CC}/expenses`)).status).toBe(403);
    expect((await sky.post(`${CC}/expenses`, expense())).status).toBe(403);
    expect((await olivia.get(`${CC}/expenses`)).status).toBe(404);
    expect((await avery.get(`${CC}/expenses`)).json.error).toBe("support_required");
  });

  it("keeps expenses, and refuses ones that make no sense", async () => {
    const made = await bea.post(`${CC}/expenses`, expense());
    expect(made.status).toBe(201);
    expect((await bea.post(`${CC}/expenses`, expense({ amountCents: 0 }))).status).toBe(422);
    expect((await bea.post(`${CC}/expenses`, expense({ category: "sales" }))).status).toBe(422);
    expect(
      (await bea.post(`${CC}/expenses`, expense({ note: "4111 1111 1111 1111" }))).status,
    ).toBe(422);
    const path = `${CC}/expenses/${made.json.id}`;
    expect((await olivia.put(`${NS}/expenses/${made.json.id}`, expense())).status).toBe(404);
    expect((await bea.put(path, expense({ amountCents: 190_000 }))).status).toBe(200);
    expect((await bea.get(`${CC}/expenses`)).json.entries[0]).toMatchObject({
      amountCents: 190_000,
      status: "saved",
    });
  });

  it("reads a receipt into a draft that counts only once it's checked", async () => {
    const before = (await bea.get(`${CC}/taxes`)).json;
    expect(
      (await bea.upload(`${CC}/receipts?name=x.txt`, Buffer.from("hello"), "text/plain")).json
        .error,
    ).toBe("receipt_type");
    const r = await bea.upload(
      `${CC}/receipts?name=photo.jpg`,
      JPG(`Store: Gulf Flour Co\nDate: ${now()}\nTotal: 64.10`),
      "image/jpeg",
    );
    expect(r.status).toBe(201);
    expect(r.json.reading).toBe(true);
    await h.app.worker.runOnce();
    const d = (await bea.get(`${CC}/expenses`)).json.drafts[0];
    expect(d).toMatchObject({
      what: "Gulf Flour Co",
      amountCents: 6410,
      on: now(),
      reading: "read",
      receipt: "photo.jpg",
    });
    expect((await bea.get(`${CC}/taxes`)).json.spent).toBe(before.spent);
    await bea.put(`${CC}/expenses/${d.id}`, {
      kind: "expense",
      what: d.what,
      amountCents: d.amountCents,
      on: d.on,
      category: d.category,
    });
    expect((await bea.get(`${CC}/expenses`)).json.drafts).toHaveLength(0);
    expect((await bea.get(`${CC}/receipts/${d.id}`)).json.url).toBeTruthy();
    expect((await olivia.get(`${NS}/receipts/${d.id}`)).status).toBe(404);

    // One it can't read is left for the person.
    const blank = await bea.upload(`${CC}/receipts?name=b.jpg`, JPG(), "image/jpeg");
    await h.app.worker.runOnce();
    const left = (await bea.get(`${CC}/expenses`)).json.drafts[0];
    expect(left).toMatchObject({ id: blank.json.id, reading: "failed", what: "" });
    expect((await bea.del(`${CC}/expenses/${left.id}`)).status).toBe(200);
  });

  it("plans for taxes with the owner's own rates", async () => {
    const rates = { federal: 20, state: 0, sales: 8.25, taxableShare: 40 };
    expect((await bea.put(`${CC}/taxes/rates`, rates)).status).toBe(200);
    expect((await bea.put(`${CC}/taxes/rates`, { ...rates, federal: 99 })).status).toBe(422);
    const period = `${now().slice(0, 4)}-1`;
    const first = `${now().slice(0, 4)}-01-01`;
    await bea.post(`${CC}/expenses`, {
      kind: "income",
      what: "Farmers market, cash",
      amountCents: 500_000,
      on: first,
      category: "sales",
    });
    const t = (await bea.get(`${CC}/taxes?period=${period}`)).json;
    expect(t.rates).toEqual(rates);
    expect(t.received).toBeGreaterThanOrEqual(500_000);
    expect(t.federal).toBe(Math.round(Math.max(0, t.received - t.spent) * 0.2));
    expect(t.total).toBe(t.federal + t.state + t.sales);
    const aside = await bea.post(`${CC}/taxes/entries`, {
      kind: "set_aside",
      period,
      amountCents: 25_000,
      on: now(),
    });
    expect(aside.status).toBe(201);
    await bea.post(`${CC}/taxes/entries`, { kind: "paid", period, amountCents: 10_000, on: now() });
    const after = (await bea.get(`${CC}/taxes?period=${period}`)).json;
    expect(after).toMatchObject({ setAside: 25_000, paid: 10_000 });
    expect((await bea.get(`${CC}/taxes?period=nope`)).status).toBe(422);
    // Nonprofits don't pay these.
    expect((await olivia.get(`${NS}/taxes`)).status).toBe(403);
    // The cash sale counts as money received everywhere.
    const year = (await bea.get(`${CC}/received?by=year`)).json.periods.at(-1);
    expect(year.cents).toBeGreaterThanOrEqual(500_000);
    const cal = await bea.get(`${CC}/calendar?from=2027-04-01&to=2027-04-30`);
    expect(cal.json.items).toContainEqual(
      expect.objectContaining({ title: "Federal estimated taxes", date: "2027-04-15" }),
    );
  });

  it("puts the year in one folder", async () => {
    const y = now().slice(0, 4);
    const info = (await bea.get(`${CC}/tax-folder?year=${y}`)).json;
    expect(info).toMatchObject({ expenses: 2, receipts: 1, donors: 0 });
    expect(info.noReceipt).toHaveLength(1);
    expect((await sky.get(`${CC}/tax-folder/download?year=${y}`)).status).toBe(403);
    const r = await bea.request("GET", `${CC}/tax-folder/download?year=${y}`);
    expect(r.status).toBe(200);
    const files = unzip(r.body as Buffer);
    const root = `crumb-and-copper-${y}-tax-folder/`;
    const names = [...files.keys()].map((n) => n.replace(root, ""));
    expect(names).toContain("Start here.txt");
    expect(names).toContain("Tax payments made.csv");
    expect(names.filter((n) => n.startsWith("Receipts/"))).toEqual([
      `Receipts/${now()} Gulf-Flour-Co 64.10.jpg`,
    ]);
    expect(files.get(`${root}Expenses by type.csv`)!.toString()).toContain("Rent,1,1900.00");
    expect(files.get(`${root}Income, every payment.csv`)!.toString()).toContain(
      "Farmers market, cash",
    );
  });

  it("gives a nonprofit its gifts and a letter for each donor", async () => {
    const y = Number(now().slice(0, 4)) - 1;
    const r = await olivia.request("GET", `${NS}/tax-folder/download?year=${y}`);
    const files = unzip(r.body as Buffer);
    const names = [...files.keys()].map((n) => n.split("/").slice(1).join("/"));
    expect(names).toContain("Gifts by donor.csv");
    expect(names).not.toContain("Tax payments made.csv");
    const letters = names.filter((n) => n.startsWith("Donor letters"));
    expect(letters.length).toBeGreaterThan(2);
    expect(
      files
        .get([...files.keys()].find((n) => n.includes(letters[0]!))!)!
        .subarray(0, 5)
        .toString(),
    ).toBe("%PDF-");
  });
});
