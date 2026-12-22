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
  myRole: string | null;
  supportSessionId: string | null;
}

export function useOrg(slug: string) {
  const [info, setInfo] = useState<OrgInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<OrgInfo>(`/api/orgs/${slug}`).then(setInfo, (e) =>
      setError(
        e instanceof ApiFailure && e.status === 404
          ? "We couldn't find that workspace, or you don't have access to it."
          : "Something went wrong.",
      ),
    );
  }, [slug]);
  return { info, error };
}
