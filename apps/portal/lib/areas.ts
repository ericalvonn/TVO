"use client";

import { useEffect, useState } from "react";

/** What the portal's menu shows. */
export interface Areas {
  booking: boolean;
  events: boolean;
  invoices: boolean;
  donations: boolean;
  messages: boolean;
}

const key = (slug: string) => `pb-portal:${slug}`;

export function forgetAreas(slug: string) {
  try {
    sessionStorage.removeItem(key(slug));
  } catch {
    // Nothing was kept.
  }
}

/**
 * The menu for a signed-in customer, kept for this visit. Pages anyone can open pass
 * `ask` as false: they show the menu only when this browser already has it.
 */
export function useAreas(slug: string, ask: boolean): Areas | null {
  const [areas, setAreas] = useState<Areas | null>(null);
  useEffect(() => {
    let on = true;
    try {
      const kept = sessionStorage.getItem(key(slug));
      if (kept) setAreas(JSON.parse(kept) as Areas);
    } catch {
      // Private windows may refuse; the menu loads again on each page.
    }
    if (ask)
      fetch(`/api/portal/${encodeURIComponent(slug)}/home`, { credentials: "same-origin" })
        .then((r) => (r.ok ? r.json() : null))
        .then((h: { messaging: boolean; areas: Omit<Areas, "messages"> } | null) => {
          if (!h) return forgetAreas(slug);
          const next = { ...h.areas, messages: h.messaging };
          try {
            sessionStorage.setItem(key(slug), JSON.stringify(next));
          } catch {
            // Shown on this page only.
          }
          if (on) setAreas(next);
        })
        .catch(() => undefined);
    return () => {
      on = false;
    };
  }, [slug, ask]);
  return areas;
}
