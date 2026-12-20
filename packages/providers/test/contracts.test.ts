/** Contract tests every adapter must pass. Real adapters join these lists when they are added. */
import { describe, expect, it } from "vitest";
import {
  createProviders,
  MemoryCalendarProvider,
  MemoryEmailProvider,
  MemoryPaymentsProvider,
  MemorySmsProvider,
  MemoryStorageProvider,
  orgKey,
} from "../src/index.js";

const ORG = "6f1c2d1e-8a4b-4c3d-9e2f-1a2b3c4d5e6f";

describe("EmailProvider", () => {
  for (const p of [new MemoryEmailProvider()]) {
    it(`${p.name}: returns an id for each message`, async () => {
      const a = await p.send({ to: "a@x.example", subject: "Hi", text: "Hello" });
      const b = await p.send({ to: "a@x.example", subject: "Hi", text: "Hello" });
      expect(a.id).not.toBe(b.id);
      expect(p.lastTo("A@x.example")?.subject).toBe("Hi");
    });
  }
});

describe("SmsProvider", () => {
  for (const p of [new MemorySmsProvider()]) {
    it(`${p.name}: requires E.164 numbers`, async () => {
      await expect(
        p.send({ to: "713-555-0100", from: "+17135550199", body: "x" }),
      ).rejects.toThrow();
      expect(
        (await p.send({ to: "+17135550100", from: "+17135550199", body: "x" })).id,
      ).toBeTruthy();
    });
  }
});

describe("PaymentsProvider", () => {
  for (const p of [new MemoryPaymentsProvider()]) {
    it(`${p.name}: creates links for whole-cent amounts and rejects unsigned webhooks`, async () => {
      await expect(
        p.createPaymentLink({
          amountCents: 10.5,
          currency: "usd",
          description: "x",
          metadata: {},
          successUrl: "https://a.example",
          cancelUrl: "https://a.example",
        }),
      ).rejects.toThrow();
      const link = await p.createPaymentLink({
        amountCents: 2500,
        currency: "usd",
        description: "Deposit",
        metadata: { org: ORG },
        successUrl: "https://a.example",
        cancelUrl: "https://a.example",
      });
      expect(link.url).toMatch(/^https:\/\//);
      expect(await p.getPaymentStatus(link.id)).toBe("pending");
      await expect(p.parseWebhook("{}", {})).rejects.toThrow(/signature/);
    });
  }
});

describe("StorageProvider", () => {
  it("keys are always scoped to an organization", () => {
    expect(orgKey(ORG, "files", "report.pdf")).toBe(`orgs/${ORG}/files/report.pdf`);
    expect(() => orgKey("not-a-uuid", "x")).toThrow();
    expect(() => orgKey(ORG, "..", "x")).toThrow();
    expect(() => orgKey(ORG, "a/b")).toThrow();
  });

  let clock = Date.now();
  for (const p of [new MemoryStorageProvider("s", () => clock)]) {
    it(`${p.name}: refuses keys outside an org prefix`, async () => {
      await expect(p.createDownloadUrl({ key: "public/everything.zip" })).rejects.toThrow();
    });
    it(`${p.name}: signed URLs verify, expire, and cannot be reused for another method`, async () => {
      const { url } = await p.createDownloadUrl({
        key: orgKey(ORG, "a.pdf"),
        expiresInSeconds: 60,
      });
      expect(p.verify(url, "GET")).toBe(true);
      expect(p.verify(url, "PUT")).toBe(false);
      expect(p.verify(url.replace(ORG, "00000000-0000-4000-8000-000000000000"), "GET")).toBe(false);
      clock += 61_000;
      expect(p.verify(url, "GET")).toBe(false);
    });
  }
});

describe("CalendarProvider", () => {
  for (const p of [new MemoryCalendarProvider()]) {
    it(`${p.name}: created events show as busy`, async () => {
      const t = await p.exchangeCode();
      const start = new Date("2027-01-05T15:00:00Z");
      await p.createEvent(t, {
        title: "Consultation",
        start,
        end: new Date(start.getTime() + 30 * 60_000),
        timezone: "America/Chicago",
      });
      const busy = await p.listBusy(t, {
        from: new Date("2027-01-05T00:00:00Z"),
        to: new Date("2027-01-06T00:00:00Z"),
      });
      expect(busy).toHaveLength(1);
    });
  }
});

describe("createProviders", () => {
  it("refuses to use fake email in production", () => {
    expect(() => createProviders({ NODE_ENV: "production" })).toThrow(
      /No production email provider/,
    );
  });
  it("uses memory email in tests", () => {
    expect(createProviders({ NODE_ENV: "test" }).email.name).toBe("memory");
  });
});
