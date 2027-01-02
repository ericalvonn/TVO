import { describe, expect, it } from "vitest";
import { brandCssVars, validateBrand } from "../src/brand.js";
import { AA_LARGE, AA_TEXT, contrastRatio } from "../src/contrast.js";
import { portalColors } from "../src/portal-theme.js";

const BRANDS: Record<string, Record<string, string>> = {
  "the default": {},
  "deep green": {
    ink: "#1B1F24",
    paper: "#FFFFFF",
    surface: "#EEF3EC",
    accent: "#244B3F",
    link: "#244B3F",
  },
  navy: {
    ink: "#101828",
    paper: "#FFFFFF",
    surface: "#F0F4FA",
    accent: "#0B2545",
    link: "#0B2545",
  },
  terracotta: {
    ink: "#2A1A14",
    paper: "#FFFDFA",
    surface: "#F7EDE6",
    accent: "#9A4528",
    link: "#8A3B20",
  },
  "a dark brand": {
    ink: "#FFFFFF",
    paper: "#101010",
    surface: "#1C1C1C",
    accent: "#E8C15A",
    link: "#F0D58A",
  },
};

describe("portal colors", () => {
  for (const [name, input] of Object.entries(BRANDS))
    for (const theme of ["light", "dark"] as const)
      it(`read well for ${name} in ${theme}`, () => {
        const { brand } = validateBrand(input);
        const c = portalColors(brandCssVars(brand), theme);
        const on = (fg: string, bg: string, min: number) =>
          expect(
            contrastRatio(c[fg]!, c[bg]!),
            `${fg} ${c[fg]} on ${bg} ${c[bg]}`,
          ).toBeGreaterThanOrEqual(min);
        for (const bg of ["--pb-paper", "--pb-card", "--pb-cream"])
          for (const fg of ["--pb-ink", "--pb-muted", "--pb-link"]) on(fg, bg, AA_TEXT);
        for (const bg of ["--pb-paper", "--pb-card"]) {
          on("--pb-danger", bg, AA_TEXT);
          on("--pb-success", bg, AA_TEXT);
          on("--pb-field-line", bg, AA_LARGE);
        }
        on("--pb-accent-text", "--pb-accent", AA_TEXT);
        on("--p-hero-text", "--p-hero", AA_TEXT);
        on("--pb-button-text", "--pb-button", AA_TEXT);
        on("--pb-field-text", "--pb-field", AA_TEXT);
        on("--p-warm-text", "--p-warm", AA_TEXT);
      });
});
