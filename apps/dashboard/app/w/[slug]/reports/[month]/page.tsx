"use client";

import Link from "next/link";
import { use } from "react";
import { ReportView, type Report } from "@/components/Report";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, useApi } from "@/components/ui";

function MonthPage({ month }: { month: string }) {
  const ws = useWs();
  const r = useApi<Report>(`/api/ws/${ws.slug}/reports/${encodeURIComponent(month)}`);
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/reports`}>All monthly reports</Link>
      </p>
      <h1>{r.data ? `${r.data.title} report` : "Monthly report"}</h1>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {r.data && <ReportView report={r.data} />}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; month: string }> }) {
  const { slug, month } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <MonthPage month={month} />
    </WorkspacePage>
  );
}
