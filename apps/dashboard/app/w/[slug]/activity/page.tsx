"use client";

import { use } from "react";
import { AuditList, type AuditEntry } from "@/components/AuditList";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, useApi } from "@/components/ui";

function ActivityLog() {
  const ws = useWs();
  const r = useApi<AuditEntry[]>(`/api/orgs/${ws.slug}/audit`);
  return (
    <div className="pb-stack">
      <h1>Activity log</h1>
      <p className="pb-muted" style={{ margin: 0, maxWidth: 680 }}>
        Who signed in, viewed sensitive notes, changed roles, exported your records or opened studio
        support access, newest first. Nobody can edit or delete these entries.
      </p>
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
