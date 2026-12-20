"use client";

import Link from "next/link";
import { Shell } from "@/components/Shell";
import type { WorkRequest } from "@/components/Studio";
import { StudioQueue } from "@/components/StudioQueue";
import { Alert, useApi } from "@/components/ui";
import { SessionGate } from "@/lib/session";

function Queue() {
  const { data, error, reload } = useApi<WorkRequest[]>("/api/studio/work");
  const open = data?.filter((r) => !["done", "declined", "cancelled"].includes(r.status)) ?? [];
  const closed = data?.filter((r) => ["done", "declined", "cancelled"].includes(r.status)) ?? [];
  return (
    <Shell>
      <p>
        <Link href="/studio">← Organizations</Link>
      </p>
      <p className="pb-eyebrow">Studio</p>
      <h1>Work queue</h1>
      <p className="pb-muted">
        Scope each request. If it fits the client&apos;s monthly time it&apos;s approved straight
        away; if not, they approve the extra time in writing first. Log time from the
        organization&apos;s page.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data && (
        <>
          <h2>Open</h2>
          <StudioQueue requests={open} showOrg onChanged={() => void reload()} />
          <details style={{ marginTop: 24 }}>
            <summary
              className="pb-link-button"
              style={{ display: "inline-flex", alignItems: "center" }}
            >
              Finished ({closed.length})
            </summary>
            <StudioQueue requests={closed} showOrg onChanged={() => void reload()} />
          </details>
        </>
      )}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <Queue />
    </SessionGate>
  );
}
