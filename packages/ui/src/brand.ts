import { AA_LARGE, AA_TEXT, contrastRatio, parseHex } from "./contrast.js";
import { PB_TOKENS } from "./tokens.js";

/**
 * An organization's brand tokens, used on its portal and website widgets.
 * Stored in organizations.branding. Every color pair a screen relies on is
 * checked for contrast before the tokens are saved.
 */
export interface BrandTokens {
  ink: string; // body text
  paper: string; // page background
  surface: string; // cards, panels
  accent: string; // large type, buttons
  link: string; // small text and links
  accentText?: string; // text on accent buttons; defaults to whichever of ink/paper reads best
  fontDisplay: string;
  fontBody: string;
  logoUrl?: string;
  /** The organization's own privacy policy, linked under its widgets and portal. */
  privacyUrl?: string;
}

export interface BrandIssue {
  field: keyof BrandTokens;
  message: string;
}

const COLOR_FIELDS = ["ink", "paper", "surface", "accent", "link", "accentText"] as const;
const FONT_NAME = /^[A-Za-z0-9 ]{1,60}$/;

export const DEFAULT_BRAND: BrandTokens = {
  ink: PB_TOKENS.color.ink,
  paper: PB_TOKENS.color.paper,
  surface: PB_TOKENS.color.cream,
  accent: PB_TOKENS.color.orange,
  link: PB_TOKENS.color.orangeDark,
  fontDisplay: "Fraunces",
  fontBody: "Manrope",
};

/** The better-reading of ink or paper on the accent color. */
export function accentTextFor(
  b: Pick<BrandTokens, "accent" | "ink" | "paper" | "accentText">,
): string {
  if (b.accentText) return b.accentText;
  return contrastRatio(b.accent, b.ink) >= contrastRatio(b.accent, b.paper) ? b.ink : b.paper;
}

/** Fills defaults and reports every problem in plain language. */
export function validateBrand(input: Record<string, unknown>): {
  brand: BrandTokens;
  issues: BrandIssue[];
} {
  const issues: BrandIssue[] = [];
  const brand = { ...DEFAULT_BRAND } as BrandTokens;
  for (const f of COLOR_FIELDS) {
    const v = input[f];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v !== "string" || !parseHex(v))
      issues.push({ field: f, message: `${f} must be a hex color like #16130F.` });
    else brand[f] = v.toUpperCase().startsWith("#") ? v.toUpperCase() : `#${v.toUpperCase()}`;
  }
  for (const f of ["fontDisplay", "fontBody"] as const) {
    const v = input[f];
    if (v === undefined || v === "") continue;
    if (typeof v !== "string" || !FONT_NAME.test(v))
      issues.push({ field: f, message: `${f} must be a plain font family name.` });
    else brand[f] = v;
  }
  if (input.logoUrl !== undefined && input.logoUrl !== "") {
    const v = input.logoUrl;
    if (typeof v !== "string" || !/^https:\/\/[^\s"'<>]+$/.test(v))
      issues.push({ field: "logoUrl", message: "logoUrl must be an https address." });
    else brand.logoUrl = v;
  }
  if (input.privacyUrl !== undefined && input.privacyUrl !== "") {
    const v = input.privacyUrl;
    if (typeof v !== "string" || !/^https:\/\/[^\s"'<>]+$/.test(v) || v.length > 300)
      issues.push({ field: "privacyUrl", message: "privacyUrl must be an https address." });
    else brand.privacyUrl = v;
  }
  if (issues.length) return { brand, issues };

  const pairs: [keyof BrandTokens, string, string, number, string][] = [
    ["ink", brand.ink, brand.paper, AA_TEXT, "Body text on the page background"],
    ["ink", brand.ink, brand.surface, AA_TEXT, "Body text on cards"],
    ["link", brand.link, brand.paper, AA_TEXT, "Links on the page background"],
    ["link", brand.link, brand.surface, AA_TEXT, "Links on cards"],
    ["accent", brand.accent, brand.paper, AA_LARGE, "Accent color for large type and buttons"],
    ["accentText", accentTextFor(brand), brand.accent, AA_TEXT, "Button text on the accent color"],
  ];
  for (const [field, fg, bg, min, what] of pairs) {
    const ratio = contrastRatio(fg, bg);
    if (ratio < min)
      issues.push({
        field,
        message: `${what} is ${ratio.toFixed(2)}:1; it needs at least ${min}:1.`,
      });
  }
  return { brand, issues };
}

/** CSS custom properties for a brand, for portals and widgets. */
export function brandCssVars(b: BrandTokens): Record<string, string> {
  const fallback = (name: string, generic: string) => `"${name}", ${generic}`;
  return {
    "--brand-ink": b.ink,
    "--brand-paper": b.paper,
    "--brand-surface": b.surface,
    "--brand-accent": b.accent,
    "--brand-accent-text": accentTextFor(b),
    "--brand-link": b.link,
    "--brand-font-display": fallback(b.fontDisplay, "Georgia, serif"),
    "--brand-font-body": fallback(b.fontBody, "system-ui, sans-serif"),
  };
}
