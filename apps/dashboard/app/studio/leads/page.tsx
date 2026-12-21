"use client";

import Link from "next/link";
import { useState } from "react";
import { Shell } from "@/components/Shell";
import { Alert, EmptyState, Select, formatDay, useApi } from "@/components/ui";
import { SessionGate } from "@/lib/session";

interface Lead {
  id: string;
  name: string;
  email: string;
  businessName: string;
  type: string;
  status: string;
  roadmapDueOn: string;
  roadmapSentAt: string | null;
  overdue: boolean;
  drafts: number;
  approved: number;
  overall: number | null;
  createdAt: string;
}

const STATUS: Record<string, string> = {
  new: "New",
  contacted: "Contacted",
  converted: "Now a client",
  closed: "Closed",
};

function Leads() {
  const [filter, setFilter] = useState("open");
  const { data, error } = useApi<{ leads: Lead[] }>(`/api/studio/leads?status=${filter}`);
  return (
    <Shell>
      <p>
        <Link href="/studio">← Organizations</Link>
      </p>
      <p className="pb-eyebrow">Studio</p>
      <h1>Diagnostic leads</h1>
      <p className="pb-muted">
        People who took the public diagnostic and asked for their roadmap. We promised each one a
        personal roadmap within 7 business days. Review the drafts, approve, send, and convert them
        when they sign up.
      </p>
      <div className="pb-row" style={{ alignItems: "flex-end" }}>
        <div style={{ minWidth: 220 }}>
          <Select label="Show" value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="open">Waiting on us</option>
            <option value="converted">Now clients</option>
            <option value="closed">Closed</option>
            <option value="all">Everyone</option>
          </Select>
        </div>
        <Link
          className="pb-button pb-button--quiet"
          href="/studio/diagnostic"
          style={{ marginBottom: 16 }}
        >
          Edit the questions
        </Link>
      </div>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data && !data.leads.length && (
        <EmptyState title="No leads here">New diagnostic leads will show up here.</EmptyState>
      )}
      {data && data.leads.length > 0 && (
        <table className="pb-table pb-table--stack">
          <thead>
            <tr>
              <th scope="col">Lead</th>
              <th scope="col">Score</th>
              <th scope="col">Roadmap</th>
              <th scope="col">Due</th>
              <th scope="col">Status</th>
            </tr>
          </thead>
          <tbody>
            {data.leads.map((l) => (
              <tr key={l.id}>
                <td data-label="Lead">
                  <Link href={`/studio/leads/${l.id}`}>
                    <strong>{l.businessName || l.name}</strong>
                  </Link>
                  <br />
                  <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
                    {l.name} · {l.type === "nonprofit" ? "Nonprofit" : "Business"}
                  </span>
                </td>
                <td data-label="Score">{l.overall === null ? "—" : `${l.overall}%`}</td>
                <td data-label="Roadmap">
                  {l.roadmapSentAt
                    ? `Sent ${formatDay(l.roadmapSentAt)}`
                    : `${l.drafts} to review · ${l.approved} approved`}
                </td>
                <td data-label="Due">
                  {formatDay(l.roadmapDueOn)}
                  {l.overdue && (
                    <>
                      {" "}
                      <span className="pb-badge pb-badge--warn">Overdue</span>
                    </>
                  )}
                </td>
                <td data-label="Status">{STATUS[l.status] ?? l.status}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <Leads />
    </SessionGate>
  );
}
