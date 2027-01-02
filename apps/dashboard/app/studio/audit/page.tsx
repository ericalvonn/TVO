"use client";

import { PageHead } from "@/components/ui";
import { useEffect, useState } from "react";
import { AuditList, type AuditEntry } from "@/components/AuditList";
import { Shell } from "@/components/Shell";
import { api } from "@/lib/api";
import { SessionGate } from "@/lib/session";

function Audit() {
  const [entries, setEntries] = useState<AuditEntry[] | null>(null);
  useEffect(() => {
    api<AuditEntry[]>("/api/studio/audit?limit=200").then(setEntries);
  }, []);
  return (
    <Shell>
      <PageHead title="Activity log">
        Every sign-in, role change, support access and settings change, across all organizations.
        Entries can&apos;t be edited or deleted.
      </PageHead>
      {entries ? <AuditList entries={entries} showOrg /> : <p role="status">Loading…</p>}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <Audit />
    </SessionGate>
  );
}
