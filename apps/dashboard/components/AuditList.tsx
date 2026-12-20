"use client";

import { formatDate } from "./ui";

export interface AuditEntry {
  id: string;
  action: string;
  actorKind: string;
  actorEmail: string | null;
  orgSlug?: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  at: string;
}

const ACTIONS: Record<string, string> = {
  "organization.created": "Organization created",
  "organization.updated": "Organization settings changed",
  "membership.invited": "Person invited",
  "membership.role_changed": "Role changed",
  "membership.removed": "Person removed",
  "support.started": "Studio support access opened",
  "support.ended": "Studio support access closed",
  "auth.signed_in": "Signed in",
  "auth.two_factor_enabled": "Two-factor sign-in turned on",
  "auth.two_factor_verified": "Two-factor code entered",
  "auth.recovery_code_used": "Recovery code used",
};

function detail(e: AuditEntry): string {
  const m = e.metadata as Record<string, string>;
  if (e.action === "membership.role_changed") return `${m.from} → ${m.to}`;
  if (e.action === "membership.invited") return `${m.email} as ${m.role}`;
  if (e.action === "organization.updated")
    return Object.keys((m as unknown as { changes?: object }).changes ?? {}).join(", ");
  return e.reason ?? "";
}

export function AuditList({
  entries,
  showOrg = false,
}: {
  entries: AuditEntry[];
  showOrg?: boolean;
}) {
  if (!entries.length) return <p className="pb-muted">Nothing recorded yet.</p>;
  return (
    <table className="pb-table pb-table--stack">
      <thead>
        <tr>
          <th scope="col">When</th>
          {showOrg && <th scope="col">Organization</th>}
          <th scope="col">What</th>
          <th scope="col">Who</th>
          <th scope="col">Details</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td data-label="When">{formatDate(e.at)}</td>
            {showOrg && <td data-label="Organization">{e.orgSlug ?? "Platform"}</td>}
            <td data-label="What">{ACTIONS[e.action] ?? e.action}</td>
            <td data-label="Who">
              {e.actorEmail ??
                (e.actorKind === "studio_admin" ? "Proof & Batter studio" : e.actorKind)}
            </td>
            <td data-label="Details">{detail(e)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
