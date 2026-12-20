"use client";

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
      <p className="pb-eyebrow">Studio</p>
      <h1>Audit log</h1>
      <p className="pb-muted">
        Every sign-in, role change, support access and settings change, across all organizations.
        Entries can&apos;t be edited or deleted.
      </p>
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
