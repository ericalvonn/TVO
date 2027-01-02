"use client";

import { Shell } from "@/components/Shell";
import type { WorkRequest } from "@/components/Studio";
import { StudioQueue } from "@/components/StudioQueue";
import { Alert, useApi, PageHead } from "@/components/ui";
import { SessionGate } from "@/lib/session";

function Queue() {
  const { data, error, reload } = useApi<WorkRequest[]>("/api/studio/work");
  const open = data?.filter((r) => !["done", "declined", "cancelled"].includes(r.status)) ?? [];
  const closed = data?.filter((r) => ["done", "declined", "cancelled"].includes(r.status)) ?? [];
  return (
    <Shell>
      <PageHead title="Work requests">
        Scope each request. If it fits the client&apos;s monthly time it&apos;s approved straight
        away; if not, they approve the extra time in writing first. Log time from the
        organization&apos;s page.
      </PageHead>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data && (
        <>
          <section className="pb-card" aria-labelledby="open-h">
            <h2 id="open-h">Open</h2>
            <StudioQueue requests={open} showOrg onChanged={() => void reload()} />
          </section>
          <details className="pb-card" style={{ marginTop: 20 }}>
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
