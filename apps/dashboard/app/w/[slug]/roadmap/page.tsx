"use client";

import Link from "next/link";
import { use } from "react";
import { EvidenceList, TaskCard } from "@/components/Roadmap";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, EmptyState, formatDay, useApi } from "@/components/ui";
import {
  STATUS_NAMES,
  type Knowledge,
  type Results,
  type RoadmapItem,
  type Task,
} from "@/lib/roadmap";

interface Data {
  items: RoadmapItem[];
  tasks: Task[];
  knowledge: Record<string, Knowledge>;
  diagnostic: { takenAt: string; results: Results } | null;
}

function Roadmap() {
  const ws = useWs();
  const { data, error, reload } = useApi<Data>(ws.manage ? `/api/ws/${ws.slug}/roadmap` : null);
  if (!ws.manage)
    return <Alert kind="info">Your roadmap is shared with owners and managers.</Alert>;
  const taskFor = (itemId: string) => data?.tasks.find((t) => t.roadmapItemId === itemId);
  const open =
    data?.items.filter((i) => i.status === "approved" || i.status === "in_progress") ?? [];
  const finished = data?.items.filter((i) => i.status === "done" || i.status === "dismissed") ?? [];
  const ownSteps = data?.tasks.filter((t) => !t.roadmapItemId && t.status === "open") ?? [];

  return (
    <>
      <h1>Your roadmap</h1>
      <p className="pb-muted">
        A few clear steps, chosen from your diagnostic, your Operating Profile and how your
        workspace is used. Every step was reviewed by a person at the studio, and each one shows
        what it&apos;s based on.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data && (
        <div className="pb-split" style={{ marginTop: 24 }}>
          <section aria-labelledby="h-steps">
            <h2 id="h-steps">Next steps</h2>
            {open.length || ownSteps.length ? (
              <ol className="pb-list">
                {open.map((i) => {
                  const t = taskFor(i.id);
                  return (
                    <li key={i.id}>
                      {i.areaName && (
                        <p className="pb-eyebrow" style={{ margin: "0 0 4px" }}>
                          {i.areaName}
                        </p>
                      )}
                      {t ? (
                        <TaskCard
                          slug={ws.slug}
                          task={{ ...t, serviceRequestStatus: t.serviceRequest?.status }}
                          guide={i.knowledgeSlug ? data.knowledge[i.knowledgeSlug] : null}
                          why={i.why}
                          onChanged={() => void reload()}
                        >
                          <EvidenceList evidence={i.evidence} />
                        </TaskCard>
                      ) : (
                        <>
                          <h3>{i.title}</h3>
                          <p className="pb-muted">{i.why}</p>
                          <EvidenceList evidence={i.evidence} />
                        </>
                      )}
                    </li>
                  );
                })}
                {ownSteps.map((t) => (
                  <li key={t.id}>
                    <TaskCard
                      slug={ws.slug}
                      task={t}
                      why={t.detail}
                      onChanged={() => void reload()}
                    />
                  </li>
                ))}
              </ol>
            ) : (
              <EmptyState
                title={data.items.length ? "All caught up" : "Your roadmap is on its way"}
              >
                {data.items.length
                  ? "You've worked through every step. The studio will suggest more as things change."
                  : data.diagnostic
                    ? "The studio is reviewing your answers. Your first steps will show here once they're approved."
                    : "Take the diagnostic and the studio will put together your first steps."}
              </EmptyState>
            )}
            {finished.length > 0 && (
              <details style={{ marginTop: 24 }}>
                <summary
                  className="pb-link-button"
                  style={{ display: "inline-flex", alignItems: "center" }}
                >
                  Finished and set aside ({finished.length})
                </summary>
                <ul className="pb-list">
                  {finished.map((i) => (
                    <li key={i.id}>
                      <strong>{i.title}</strong>{" "}
                      <span className="pb-badge">{STATUS_NAMES[i.status]}</span>
                      {i.completedAt && (
                        <span className="pb-muted"> · {formatDay(i.completedAt)}</span>
                      )}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
          <aside aria-labelledby="h-diag" className="pb-card">
            <h2 id="h-diag">Your diagnostic</h2>
            {data.diagnostic ? (
              <>
                <p style={{ margin: "0 0 8px" }}>
                  <strong>{data.diagnostic.results.overall}%</strong> overall, taken{" "}
                  {formatDay(data.diagnostic.takenAt)}.
                </p>
                <p className="pb-muted">Start with: {data.diagnostic.results.focus.name}.</p>
                <Link className="pb-button pb-button--quiet" href={`${ws.base}/diagnostic`}>
                  See results or take it again
                </Link>
              </>
            ) : (
              <>
                <p className="pb-muted">
                  Twelve quick questions show where you&apos;re strong and where to start.
                </p>
                <Link className="pb-button pb-button--accent" href={`${ws.base}/diagnostic`}>
                  Take the diagnostic
                </Link>
              </>
            )}
          </aside>
        </div>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Roadmap />
    </WorkspacePage>
  );
}
