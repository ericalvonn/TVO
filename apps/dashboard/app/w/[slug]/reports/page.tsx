"use client";

import Link from "next/link";
import { use } from "react";
import { ReportView, type Report } from "@/components/Report";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, formatDay, useApi } from "@/components/ui";

interface Reports {
  current: Report;
  past: { month: string; title: string; headline: string; emailedAt: string | null }[];
}

function ReportsPage() {
  const ws = useWs();
  const r = useApi<Reports>(`/api/ws/${ws.slug}/reports`);
  return (
    <div className="pb-stack">
      <h1>Monthly report</h1>
      <p className="pb-muted" style={{ margin: 0, maxWidth: 680 }}>
        How the month went, in plain words. Owners get it by email at the start of each month.
      </p>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {r.data && (
        <>
          <ReportView report={r.data.current} />
          <section className="pb-stack" aria-labelledby="past-h">
            <h2 id="past-h" style={{ margin: 0 }}>
              Past months
            </h2>
            {!r.data.past.length ? (
              <p className="pb-muted">Your first report arrives at the start of next month.</p>
            ) : (
              <ul className="pb-list pb-stack" style={{ padding: 0 }}>
                {r.data.past.map((p) => (
                  <li key={p.month} className="pb-card">
                    <Link href={`${ws.base}/reports/${p.month.slice(0, 7)}`}>
                      <strong>{p.title}</strong>
                    </Link>
                    <p style={{ margin: "4px 0 0" }}>{p.headline}</p>
                    {p.emailedAt && (
                      <p className="pb-muted" style={{ margin: "4px 0 0", fontSize: "0.875rem" }}>
                        Emailed {formatDay(p.emailedAt)}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <ReportsPage />
    </WorkspacePage>
  );
}
