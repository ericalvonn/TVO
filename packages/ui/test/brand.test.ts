import { describe, expect, it } from "vitest";
import { contrastRatio, PB_TOKENS, validateBrand } from "../src/index.js";

describe("contrast", () => {
  it("matches known WCAG values", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 1);
    expect(contrastRatio("#777777", "#FFFFFF")).toBeCloseTo(4.48, 1);
  });

  it("Proof & Batter's own pairs meet the standard", () => {
    const c = PB_TOKENS.color;
    expect(contrastRatio(c.ink, c.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(c.ink, c.cream)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(c.orangeDark, c.paper)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(c.orangeDark, c.cream)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(c.orange, c.paper)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(c.muted, c.paper)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("validateBrand", () => {
  it("accepts good tokens and fills defaults", () => {
    const { brand, issues } = validateBrand({
      ink: "#1b1f24",
      paper: "#ffffff",
      surface: "#eef4f1",
      accent: "#1f7a5a",
      link: "#17604a",
    });
    expect(issues).toEqual([]);
    expect(brand.fontBody).toBe("Manrope");
  });

  it("explains low-contrast links in plain language", () => {
    const { issues } = validateBrand({ link: "#F4A261" });
    expect(issues[0]?.field).toBe("link");
    expect(issues[0]?.message).toMatch(/needs at least 4.5:1/);
  });

  it("rejects values that are not colors, fonts or https logos", () => {
    const { issues } = validateBrand({
      ink: "red",
      fontBody: "x; } body { display:none",
      logoUrl: "javascript:alert(1)",
    });
    expect(issues.map((i) => i.field).sort()).toEqual(["fontBody", "ink", "logoUrl"]);
  });
});
