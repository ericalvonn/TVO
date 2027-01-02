"use client";

import { useEffect, useState } from "react";
import { api, ApiFailure } from "./api";

export interface OrgInfo {
  org: {
    slug: string;
    name: string;
    type: string;
    status: string;
    timezone: string;
    labels: Record<string, string>;
  };
  plan: { name: string } | null;
  entitlements: { modules: string[] };
  /** Whether the studio connected their website for changes from here. */
  website: boolean;
  myRole: string | null;
  supportSessionId: string | null;
}

// Kept between pages so the menu doesn't blink; every page still loads it again.
const last = new Map<string, OrgInfo>();

export function useOrg(slug: string) {
  const [info, setInfo] = useState<OrgInfo | null>(last.get(slug) ?? null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<OrgInfo>(`/api/orgs/${slug}`).then(
      (i) => {
        last.set(slug, i);
        setInfo(i);
        setError(null);
      },
      (e) => {
        last.delete(slug);
        setInfo(null);
        setError(
          e instanceof ApiFailure && e.status === 404
            ? "We couldn't find that workspace, or you don't have access to it."
            : "Something went wrong.",
        );
      },
    );
  }, [slug]);
  return { info: info?.org.slug === slug ? info : null, error };
}
