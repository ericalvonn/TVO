import { describe, expect, it } from "vitest";
import { cleanReceipt } from "../src/receipts.js";
import { createReceiptReader } from "../src/registry.js";

const live = { NODE_ENV: "production", ANTHROPIC_API_KEY: "sk-ant-test" };

describe("reading receipts", () => {
  it("stays off in production, even with a Claude key, until it's turned on by name", () => {
    expect(createReceiptReader(live)).toBeNull();
    expect(createReceiptReader({ ...live, RECEIPT_READER: "claude" })).not.toBeNull();
    expect(() => createReceiptReader({ ...live, RECEIPT_READER: "test" })).toThrow();
  });

  it("keeps only answers that make sense", () => {
    const r = {
      isReceipt: true,
      store: " Gulf  Flour ",
      date: "2027-01-02",
      total: 64.1,
      category: "supplies" as const,
    };
    const clean = (x: object) => cleanReceipt({ ...r, ...x }, "2027-01-03");
    expect(clean({})).toEqual({
      store: "Gulf Flour",
      date: "2027-01-02",
      amountCents: 6410,
      category: "supplies",
    });
    expect(clean({ date: "2027-02-30" })?.date).toBeNull();
    expect(clean({ date: "2031-01-01" })?.date).toBeNull();
    expect(clean({ total: -5 })?.amountCents).toBeNull();
    expect(clean({ store: "4111 1111 1111 1111" })?.store).toBeNull();
    expect(clean({ isReceipt: false })).toBeNull();
  });
});
