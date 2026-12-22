"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { Alert, EmptyState } from "@/components/ui";
import { api } from "@/lib/api";
import { SessionGate } from "@/lib/session";

interface OrgRow {
  slug: string;
  name: string;
  type: string;
  status: string;
  plan: { name: string; studioMinutes: number } | null;
  workspaceUsers: number;
  portalUsers: number;
}

const TYPE: Record<string, string> = {
  nonprofit: "Nonprofit",
  business: "Business",
  studio: "Studio",
};
const STATUS: Record<string, string> = {
  onboarding: "Onboarding",
  active: "Active",
  paused: "Paused",
  archived: "Archived",
};

function Studio() {
  const [orgs, setOrgs] = useState<OrgRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api<OrgRow[]>("/api/studio/orgs").then(setOrgs, (e) => setError(e.message));
  }, []);

  return (
    <Shell>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <div>
          <p className="pb-eyebrow">Studio</p>
          <h1>Organizations</h1>
        </div>
        <div className="pb-row">
          <Link className="pb-button pb-button--quiet" href="/studio/dashboard">
            Dashboard
          </Link>
          <Link className="pb-button pb-button--quiet" href="/studio/system">
            System health
          </Link>
          <Link className="pb-button pb-button--quiet" href="/studio/leads">
            Diagnostic leads
          </Link>
          <Link className="pb-button pb-button--quiet" href="/studio/work">
            Work queue
          </Link>
          <Link className="pb-button pb-button--quiet" href="/studio/audit">
            Audit log
          </Link>
          <Link className="pb-button pb-button--accent" href="/studio/orgs/new">
            Add an organization
          </Link>
        </div>
      </div>
      {error && <Alert kind="error">{error}</Alert>}
      {orgs && !orgs.length && <EmptyState title="No organizations yet" />}
      {orgs && orgs.length > 0 && (
        <table className="pb-table pb-table--stack">
          <thead>
            <tr>
              <th scope="col">Organization</th>
              <th scope="col">Plan</th>
              <th scope="col">Status</th>
              <th scope="col">People</th>
              <th scope="col">Studio hours</th>
            </tr>
          </thead>
          <tbody>
            {orgs.map((o) => (
              <tr key={o.slug}>
                <td data-label="Organization">
                  <Link href={`/studio/orgs/${o.slug}`}>
                    <strong>{o.name}</strong>
                  </Link>
                  <br />
                  <span className="pb-muted">{TYPE[o.type]}</span>
                </td>
                <td data-label="Plan">{o.plan?.name ?? "—"}</td>
                <td data-label="Status">
                  <span className={`pb-badge${o.status === "onboarding" ? " pb-badge--warn" : ""}`}>
                    {STATUS[o.status]}
                  </span>
                </td>
                <td data-label="People">
                  {o.workspaceUsers} team · {o.portalUsers} portal
                </td>
                <td data-label="Studio hours">
                  {o.plan ? `— of ${o.plan.studioMinutes / 60} a month` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <p className="pb-muted" style={{ marginTop: 24, fontSize: "0.875rem" }}>
        Revenue, hours used, unpaid invoices and clients who may leave are on the{" "}
        <Link href="/studio/dashboard">studio dashboard</Link>.
      </p>
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <Studio />
    </SessionGate>
  );
}
