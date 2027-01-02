"use client";

import Link from "next/link";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, EmptyState, useApi, PageHead } from "@/components/ui";
import type { EventRow } from "@/lib/scheduling";

const STATUS: Record<EventRow["status"], string> = {
  draft: "Draft — not public",
  published: "Open",
  cancelled: "Cancelled",
};
const AUDIENCE: Record<EventRow["audience"], string> = {
  youth: "Youth",
  adults: "Adults",
  all: "Everyone",
};

function Events() {
  const ws = useWs();
  const [past, setPast] = useState(false);
  const { data, error } = useApi<{ manage: boolean; events: EventRow[] }>(
    `/api/ws/${ws.slug}/events`,
  );
  const rows = (data?.events ?? []).filter((e) => e.past === past);
  if (!past) rows.reverse();
  return (
    <div className="pb-stack">
      <PageHead
        title="Events"
        actions={
          data?.manage && (
            <Link href={`${ws.base}/events/new`} className="pb-button pb-button--accent">
              Plan an event
            </Link>
          )
        }
      >
        Classes, camps and pop-ups people sign up for.
      </PageHead>
      <div className="pb-row" role="group" aria-label="Which events">
        {[false, true].map((p) => (
          <button
            key={String(p)}
            type="button"
            className="pb-button pb-button--quiet"
            aria-pressed={past === p}
            style={past === p ? { background: "var(--pb-cream)" } : undefined}
            onClick={() => setPast(p)}
          >
            {p ? "Past" : "Coming up"}
          </button>
        ))}
      </div>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data && !rows.length && (
        <EmptyState title={past ? "No past events" : "No events coming up"}>
          {!past && data.manage
            ? "Plan one, then publish it when registration should open."
            : undefined}
        </EmptyState>
      )}
      {rows.length > 0 && (
        <ul className="pb-list pb-card">
          {rows.map((e) => (
            <li key={e.id} className="pb-row" style={{ justifyContent: "space-between" }}>
              <div>
                <p style={{ margin: 0, fontWeight: 700 }}>
                  <Link href={`${ws.base}/events/${e.slug}`}>{e.title}</Link>{" "}
                  <span className={`pb-badge${e.status === "published" ? "" : " pb-badge--warn"}`}>
                    {STATUS[e.status]}
                  </span>
                </p>
                <p className="pb-muted" style={{ margin: 0 }}>
                  {e.when} · {AUDIENCE[e.audience]}
                  {e.location && ` · ${e.location}`} ·{" "}
                  {e.capacity === null
                    ? "No limit"
                    : `${e.capacity - (e.spotsLeft ?? 0)} of ${e.capacity} spots filled`}
                </p>
              </div>
              {e.status === "published" && (
                <Link href={`${ws.base}/events/${e.slug}/check-in`} className="pb-button">
                  Check in {e.title}
                </Link>
              )}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Events />
    </WorkspacePage>
  );
}
