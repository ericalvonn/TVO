"use client";

import { useEffect, useState } from "react";

interface Legal {
  privacyUrl: string | null;
  termsUrl: string | null;
}

/** Proof & Batter's privacy policy and terms, on every page. Hosted on its own site. */
export function LegalFooter({
  orgName,
  orgPrivacyUrl,
}: {
  orgName?: string;
  orgPrivacyUrl?: string;
}) {
  const [legal, setLegal] = useState<Legal | null>(null);
  useEffect(() => {
    fetch("/api/public/legal", { credentials: "omit" })
      .then((r) => (r.ok ? (r.json() as Promise<Legal>) : null))
      .then(setLegal)
      .catch(() => setLegal(null));
  }, []);
  const links: [string, string][] = [];
  if (orgPrivacyUrl) links.push([orgPrivacyUrl, `${orgName ?? "Their"} privacy policy`]);
  if (legal?.privacyUrl)
    links.push([legal.privacyUrl, orgPrivacyUrl ? "Platform privacy policy" : "Privacy policy"]);
  if (legal?.termsUrl) links.push([legal.termsUrl, "Terms of use"]);
  if (!links.length) return null;
  return (
    <footer
      className="pb-container"
      style={{ borderTop: "1px solid var(--pb-line)", marginTop: 48, padding: "16px 16px 32px" }}
    >
      <nav aria-label="Legal">
        <ul className="pb-row" style={{ listStyle: "none", margin: 0, padding: 0, gap: 16 }}>
          {links.map(([href, label]) => (
            <li key={href + label}>
              <a
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                style={{ display: "inline-block", minHeight: 44, lineHeight: "44px" }}
              >
                {label}
              </a>
            </li>
          ))}
        </ul>
      </nav>
    </footer>
  );
}
