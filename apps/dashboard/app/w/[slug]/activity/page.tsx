"use client";

import { use } from "react";
import { AuditList, type AuditEntry } from "@/components/AuditList";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, useApi, PageHead } from "@/components/ui";

function ActivityLog() {
  const ws = useWs();
  const r = useApi<AuditEntry[]>(`/api/orgs/${ws.slug}/audit`);
  return (
    <div className="pb-stack">
      <PageHead title="Activity log">
        Who signed in, viewed sensitive notes, changed roles, exported your records or opened studio
        support access, newest first. Nobody can edit or delete these entries.
      </PageHead>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {r.data ? <AuditList entries={r.data} /> : !r.error && <p role="status">Loading…</p>}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <ActivityLog />
    </WorkspacePage>
  );
}
