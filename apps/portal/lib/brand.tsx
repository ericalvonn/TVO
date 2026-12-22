"use client";

import { LegalFooter } from "@/components/LegalFooter";
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";

export interface PublicOrg {
  slug: string;
  name: string;
  type: string;
  labels: Record<string, string>;
  brand: { logoUrl?: string; privacyUrl?: string; fontDisplay: string; fontBody: string };
  cssVars: Record<string, string>;
}

/** Loads the organization's public profile and paints the page in its brand. */
export function BrandedPage({
  slug,
  children,
}: {
  slug: string;
  children: (org: PublicOrg) => ReactNode;
}) {
  const [org, setOrg] = useState<PublicOrg | null | "missing">(null);
  useEffect(() => {
    fetch(`/api/public/orgs/${encodeURIComponent(slug)}`).then(
      async (r) => setOrg(r.ok ? await r.json() : "missing"),
      () => setOrg("missing"),
    );
  }, [slug]);

  if (org === null)
    return (
      <p className="pb-container" role="status" style={{ paddingTop: 48 }}>
        Loading…
      </p>
    );
  if (org === "missing") {
    return (
      <main id="main" className="pb-container" style={{ maxWidth: 520, paddingTop: 72 }}>
        <h1>We couldn&apos;t find that portal</h1>
        <p>Check the link in your email and try again.</p>
      </main>
    );
  }
  const v = org.cssVars;
  const style = {
    ...v,
    "--pb-ink": v["--brand-ink"],
    "--pb-paper": v["--brand-paper"],
    "--pb-surface": v["--brand-surface"],
    "--pb-cream": v["--brand-surface"],
    "--pb-accent": v["--brand-accent"],
    "--pb-accent-text": v["--brand-accent-text"],
    "--pb-link": v["--brand-link"],
    "--pb-font-display": v["--brand-font-display"],
    "--pb-font-body": v["--brand-font-body"],
    background: "var(--pb-paper)",
    color: "var(--pb-ink)",
    fontFamily: "var(--pb-font-body)",
    minHeight: "100vh",
  } as CSSProperties;
  const families = [...new Set([org.brand.fontDisplay, org.brand.fontBody])].filter((f) =>
    /^[A-Za-z0-9 ]{1,40}$/.test(f ?? ""),
  );
  return (
    <div style={style}>
      {families.length > 0 && (
        // Brand fonts come from Google Fonts; the CSS variables fall back to system fonts.
        <link
          rel="stylesheet"
          precedence="default"
          href={`https://fonts.googleapis.com/css2?${families
            .map((f) => `family=${encodeURIComponent(f).replace(/%20/g, "+")}:wght@400;600;700`)
            .join("&")}&display=swap`}
        />
      )}
      <a className="pb-skip" href="#main">
        Skip to main content
      </a>
      <header className="pb-container" style={{ paddingTop: 24 }}>
        {org.brand.logoUrl ? (
          <img src={org.brand.logoUrl} alt={org.name} style={{ maxHeight: 48 }} />
        ) : (
          <p
            style={{
              fontFamily: "var(--pb-font-display)",
              fontSize: "1.25rem",
              fontWeight: 600,
              margin: 0,
            }}
          >
            {org.name}
          </p>
        )}
      </header>
      {children(org)}
      <LegalFooter orgName={org.name} orgPrivacyUrl={org.brand.privacyUrl} />
    </div>
  );
}
