// By package name, not file: the portal bundles this file as it is.
import { AA_LARGE, AA_TEXT, contrastRatio, parseHex, relativeLuminance } from "@pb/ui/contrast";

/**
 * The customer portal's colors, light and dark, worked out from one organization's
 * brand. The brand's own accent leads in both; everything else is mixed from it and
 * moved until it reads well, so any saved brand gives a readable dark portal.
 */
export type PortalTheme = "light" | "dark";

/** `part` of the way from a to b. */
export function mix(a: string, b: string, part: number): string {
  const x = parseHex(a);
  const y = parseHex(b);
  if (!x || !y) return a;
  return `#${x
    .map((c, i) =>
      Math.round(c + (y[i]! - c) * part)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** The color, moved toward `to` only as far as it needs to read on every background. */
export function readable(color: string, on: string[], to: string, min: number = AA_TEXT): string {
  for (let t = 0; t < 1; t += 0.04) {
    const c = mix(color, to, t);
    if (on.every((bg) => contrastRatio(c, bg) >= min)) return c;
  }
  return to;
}

const isLight = (c: string) => relativeLuminance(c) > 0.4;

/** Takes the `--brand-*` variables the API sends and returns every color a portal page uses. */
export function portalColors(
  vars: Record<string, string>,
  theme: PortalTheme,
): Record<string, string> {
  const ink = vars["--brand-ink"]!;
  const paper = vars["--brand-paper"]!;
  const surface = vars["--brand-surface"]!;
  const accent = vars["--brand-accent"]!;
  const accentText = vars["--brand-accent-text"]!;
  const link = vars["--brand-link"]!;
  const hero = {
    "--p-hero": accent,
    "--p-hero-text": accentText,
    // Always on the far side of the accent from its text, so words stay readable over it.
    "--p-ring": isLight(accentText) ? "rgb(0 0 0 / 13%)" : "rgb(255 255 255 / 22%)",
  };
  if (theme === "light") {
    const bright = isLight(paper);
    const page = bright ? surface : paper;
    const card = bright ? "#ffffff" : surface;
    const both = [page, card];
    const soft = mix(card, accent, 0.1);
    return {
      ...hero,
      "--pb-ink": ink,
      "--pb-paper": page,
      "--pb-card": card,
      "--pb-surface": soft,
      "--pb-cream": soft,
      "--pb-line": mix(card, ink, 0.14),
      "--pb-muted": readable(mix(ink, page, 0.32), [...both, soft], ink),
      "--pb-link": readable(link, [...both, soft], ink),
      "--pb-accent": accent,
      "--pb-accent-text": accentText,
      "--pb-button": ink,
      "--pb-button-text": card,
      "--pb-button-hover": mix(ink, card, 0.18),
      "--pb-field": card,
      "--pb-field-text": ink,
      "--pb-field-line": readable(mix(ink, card, 0.5), both, ink, AA_LARGE),
      "--p-warm": mix(card, accent, 0.16),
      "--p-warm-text": readable(link, [mix(card, accent, 0.16)], ink),
      "--pb-danger": bright ? "#a3261b" : "#ffb4a8",
      "--pb-success": bright ? "#2f6b3a" : "#a5d9b2",
      "--pb-error-surface": bright ? "#fdf3f2" : card,
      "--pb-success-surface": bright ? "#f1f7f2" : card,
    };
  }
  const page = mix("#151918", accent, 0.05);
  const card = mix("#212726", accent, 0.07);
  const soft = mix("#2b3230", accent, 0.13);
  const all = [page, card, soft];
  const white = "#ffffff";
  const tint = readable(mix(link, white, 0.2), all, white, 5);
  // A dark brand color would sink into a dark page: its buttons take the lighter tint.
  const seen = contrastRatio(accent, card) >= AA_LARGE;
  const button = seen ? accent : tint;
  return {
    ...hero,
    "--pb-ink": "#f3f0ea",
    "--pb-paper": page,
    "--pb-card": card,
    "--pb-surface": soft,
    "--pb-cream": soft,
    "--pb-line": mix("#3e4744", accent, 0.14),
    "--pb-muted": readable("#b6bdb8", all, white),
    "--pb-link": tint,
    "--pb-accent": button,
    "--pb-accent-text": seen ? accentText : "#141817",
    "--pb-button": tint,
    "--pb-button-text": "#141817",
    "--pb-button-hover": mix(tint, white, 0.3),
    "--pb-field": page,
    "--pb-field-text": "#f3f0ea",
    "--pb-field-line": readable("#84908c", all, white, AA_LARGE),
    "--p-warm": mix(card, accent, 0.28),
    "--p-warm-text": readable(tint, [mix(card, accent, 0.28)], white),
    "--pb-danger": readable("#ffb4a8", all, white),
    "--pb-success": readable("#a5d9b2", all, white),
    "--pb-error-surface": card,
    "--pb-success-surface": card,
  };
}
