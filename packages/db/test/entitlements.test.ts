import { describe, expect, it } from "vitest";
import { resolveEntitlements, SEED_PLANS } from "../src/index.js";

const growth = SEED_PLANS.find((p) => p.code === "growth")!;
const foundation = SEED_PLANS.find((p) => p.code === "foundation")!;

describe("resolveEntitlements", () => {
  it("gives a plan's modules and limits", () => {
    const e = resolveEntitlements(foundation);
    expect(e.modules).toContain("crm");
    expect(e.modules).not.toContain("proof_room_vault");
    expect(e.limits.email_campaigns_per_month).toBe(1);
  });

  it("higher plans include everything lower plans do", () => {
    const order = ["foundation", "growth", "managed", "partner"];
    for (let i = 1; i < order.length; i++) {
      const lower = SEED_PLANS.find((p) => p.code === order[i - 1])!.modules;
      const higher = SEED_PLANS.find((p) => p.code === order[i])!.modules;
      for (const m of lower) expect(higher, `${order[i]} should include ${m}`).toContain(m);
    }
  });

  it("applies studio overrides in both directions and ignores unknown keys", () => {
    const e = resolveEntitlements(growth, { credit_tracker: false, sms: true, made_up: true });
    expect(e.modules).not.toContain("credit_tracker");
    expect(e.modules).toContain("sms");
    expect(e.modules).not.toContain("made_up");
  });

  it("overrides limits with valid numbers only", () => {
    const e = resolveEntitlements(foundation, {}, {
      email_campaigns_per_month: 3,
      bad: -1,
    } as Record<string, number>);
    expect(e.limits.email_campaigns_per_month).toBe(3);
    expect(e.limits.bad).toBeUndefined();
  });

  it("an organization with no plan has only its overrides", () => {
    expect(resolveEntitlements(null, { crm: true }).modules).toEqual(["crm"]);
  });

  it("Site Care has no platform modules", () => {
    expect(resolveEntitlements(SEED_PLANS.find((p) => p.code === "site_care")!).modules).toEqual([
      "site_care",
    ]);
  });
});
