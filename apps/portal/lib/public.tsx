"use client";

import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { useAreas } from "./areas";
import { BrandedPage, type PublicOrg } from "./brand";
import { PortalMenu } from "./portal";

/** A branded page anyone can open, signed in or not. */
export function PublicPage({
  slug,
  children,
}: {
  slug: string;
  children: (org: PublicOrg) => ReactNode;
}) {
  const areas = useAreas(slug, false);
  return (
    <BrandedPage
      slug={slug}
      bar={areas ? <PortalMenu slug={slug} areas={areas} /> : <span className="p-gap" />}
    >
      {(org) => (
        <main id="main" className="p-main" data-menu={areas ? true : undefined}>
          {children(org)}
          {!areas && (
            <p className="pb-muted" style={{ marginTop: 32, fontSize: "0.875rem" }}>
              Have an account with {org.name}? <Link href={`/${slug}`}>Go to your portal</Link>.
            </p>
          )}
        </main>
      )}
    </BrandedPage>
  );
}

/** Hosts an embeddable widget, exactly as a client's website does. */
export function Widget({
  name,
  attrs,
}: {
  name: "booking" | "events" | "donate";
  attrs: Record<string, string | undefined>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const key = JSON.stringify(attrs);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    // Each inserted script runs again and mounts any host not yet mounted.
    const s = document.createElement("script");
    s.src = `/widgets/${name}.js`;
    s.async = true;
    document.body.appendChild(s);
    return () => s.remove();
  }, [name, key]);
  const data: Record<string, string> = { [`data-pb-${name}`]: "" };
  for (const [k, v] of Object.entries(attrs)) if (v) data[`data-${k}`] = v;
  return <div key={key} ref={host} className="p-widget" {...data} />;
}

/** The manage token rides in the URL fragment, so it never reaches server logs. */
export function tokenFromHash(name = "token"): string | null {
  if (typeof window === "undefined") return null;
  const m = new RegExp(`(?:^|[#&])${name}=([A-Za-z0-9_-]{20,100})`).exec(window.location.hash);
  return m ? m[1]! : null;
}

export function CalendarLinks({
  links,
  file,
}: {
  links: { google: string; outlook: string; ics: string };
  file: string;
}) {
  const ics = `data:text/calendar;charset=utf-8,${encodeURIComponent(links.ics)}`;
  return (
    <ul
      className="pb-row"
      style={{ listStyle: "none", padding: 0, margin: 0 }}
      aria-label="Add to your calendar"
    >
      <li>
        <a
          className="pb-button pb-button--quiet"
          href={links.google}
          target="_blank"
          rel="noopener noreferrer"
        >
          Add to Google Calendar
        </a>
      </li>
      <li>
        <a
          className="pb-button pb-button--quiet"
          href={links.outlook}
          target="_blank"
          rel="noopener noreferrer"
        >
          Add to Outlook
        </a>
      </li>
      <li>
        <a className="pb-button pb-button--quiet" href={ics} download={file}>
          Download for Apple or other calendars
        </a>
      </li>
    </ul>
  );
}
