"use client";

import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  TextArea,
  formatDate,
  formatDay,
  formatMinutes,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import {
  StudioMeter,
  STATUS,
  approvalText,
  type StudioSummary,
  type TimeEntry,
  type WorkRequest,
} from "@/components/Studio";

function Approve({ r, onDone }: { r: WorkRequest; onDone: () => void }) {
  const ws = useWs();
  const [name, setName] = useState("");
  const act = useAction();
  return (
    <form
      className="pb-card pb-card--cream pb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(`/api/orgs/${ws.slug}/studio-work/${r.id}/approve`, {
            body: { signedName: name },
          });
          onDone();
        }, "Approved. The studio can start.");
      }}
    >
      <p style={{ margin: 0 }}>
        This needs about <strong>{formatMinutes(r.estimateMinutes ?? 0)}</strong>. Your plan covers{" "}
        {formatMinutes((r.estimateMinutes ?? 0) - r.overage.estimatedMinutes)} of it this month. The
        rest, {formatMinutes(r.overage.estimatedMinutes)}, is billed at{" "}
        {formatMoney(r.overage.rateCentsPerHour)} per hour, up to{" "}
        <strong>{formatMoney(r.overage.estimatedCents)}</strong>.
      </p>
      {r.scopeNote && <p style={{ margin: 0 }}>Studio note: {r.scopeNote}</p>}
      <blockquote
        style={{ margin: 0, paddingLeft: 12, borderLeft: "3px solid var(--pb-ink)" }}
        aria-live="polite"
      >
        {approvalText(name, r)}
      </blockquote>
      <Field
        label="Type your full name to approve"
        value={name}
        onChange={(e) => setName(e.target.value)}
        autoComplete="name"
      />
      <Messages error={act.error} done={act.done} />
      <div className="pb-row">
        <button
          type="submit"
          className="pb-button pb-button--accent"
          disabled={name.trim().length < 2 || act.busy}
        >
          Approve the extra time
        </button>
      </div>
    </form>
  );
}

function StudioWork() {
  const ws = useWs();
  const { data, reload, error } = useApi<{
    summary: StudioSummary;
    requests: WorkRequest[];
    entries: TimeEntry[];
  }>(ws.manage ? `/api/orgs/${ws.slug}/studio-work` : null);
  const [title, setTitle] = useState("");
  const [details, setDetails] = useState("");
  const act = useAction();
  if (!ws.manage) return <Alert kind="info">Your owner or manager asks the studio for work.</Alert>;
  return (
    <>
      <h1>Studio work</h1>
      <p className="pb-muted">
        Ask Proof &amp; Batter for changes to your site and tools. We tell you how long it&apos;ll
        take before we start, and we never go past your plan without your written approval.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      <div className="pb-split" style={{ marginTop: 16 }}>
        <div className="pb-stack">
          <section aria-labelledby="h-reqs">
            <h2 id="h-reqs">Your requests</h2>
            {data?.requests.length === 0 && <EmptyState title="No requests yet" />}
            <ul className="pb-list">
              {data?.requests.map((r) => (
                <li key={r.id} className="pb-stack">
                  <div className="pb-row" style={{ justifyContent: "space-between" }}>
                    <strong>{r.title}</strong>
                    <span
                      className={`pb-badge${r.status === "awaiting_approval" ? " pb-badge--warn" : ""}`}
                    >
                      {STATUS[r.status] ?? r.status}
                    </span>
                  </div>
                  {r.details && <p style={{ margin: 0 }}>{r.details}</p>}
                  <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                    Asked by {r.requestedBy ?? "your team"} on {formatDate(r.createdAt)}
                    {r.estimateMinutes ? ` · estimate ${formatMinutes(r.estimateMinutes)}` : ""}
                    {r.approval?.kind === "within_allowance" ? " · covered by your plan" : ""}
                    {r.approval?.kind === "onboarding" ? " · part of onboarding" : ""}
                  </p>
                  {r.approval?.text && (
                    <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                      Approved in writing: &ldquo;{r.approval?.text}&rdquo;
                    </p>
                  )}
                  {r.closedReason && (
                    <p className="pb-muted" style={{ margin: 0 }}>
                      Reason: {r.closedReason}
                    </p>
                  )}
                  {r.status === "awaiting_approval" && (
                    <Approve r={r} onDone={() => void reload()} />
                  )}
                  {["requested", "awaiting_approval", "approved"].includes(r.status) && (
                    <div>
                      <button
                        type="button"
                        className="pb-link-button"
                        onClick={() =>
                          confirm(`Cancel "${r.title}"?`) &&
                          void act.run(async () => {
                            await api(`/api/orgs/${ws.slug}/studio-work/${r.id}/cancel`, {
                              body: {},
                            });
                            await reload();
                          }, "Cancelled.")
                        }
                      >
                        Cancel this request
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
          <section aria-labelledby="h-ledger">
            <h2 id="h-ledger">Time log</h2>
            {data?.entries.length ? (
              <table className="pb-table pb-table--stack">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Work</th>
                    <th scope="col">Time</th>
                    <th scope="col">Counted as</th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((e) => (
                    <tr key={e.id} style={e.voided ? { opacity: 0.6 } : undefined}>
                      <td data-label="Date">{formatDay(e.workDate)}</td>
                      <td data-label="Work">
                        {e.description}
                        {e.request ? <span className="pb-muted"> · {e.request}</span> : null}
                        {e.voided && <span className="pb-muted"> · removed: {e.voidReason}</span>}
                      </td>
                      <td data-label="Time">{formatMinutes(e.minutes)}</td>
                      <td data-label="Counted as">
                        {e.voided
                          ? "Not counted"
                          : e.category === "onboarding"
                            ? "Onboarding"
                            : e.overageMinutes
                              ? `${formatMinutes(e.allowanceMinutes)} plan + ${formatMinutes(e.overageMinutes)} extra`
                              : "Plan"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="pb-muted">No time logged yet.</p>
            )}
          </section>
        </div>
        <div className="pb-stack">
          {data && (
            <section className="pb-card" aria-labelledby="h-allow">
              <h2 id="h-allow">This month</h2>
              <StudioMeter s={data.summary} />
            </section>
          )}
          <form
            className="pb-card pb-stack"
            aria-labelledby="h-ask"
            onSubmit={(e) => {
              e.preventDefault();
              void act.run(async () => {
                await api(`/api/orgs/${ws.slug}/studio-work`, { body: { title, details } });
                setTitle("");
                setDetails("");
                await reload();
              }, "Sent. We'll scope it and let you know.");
            }}
          >
            <h2 id="h-ask">Ask for something</h2>
            <Field
              label="What do you need?"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
            />
            <TextArea
              label="Details (optional)"
              value={details}
              onChange={(e) => setDetails(e.target.value)}
            />
            <Messages error={act.error} done={act.done} />
            <div>
              <button
                type="submit"
                className="pb-button pb-button--accent"
                disabled={!title.trim() || act.busy}
              >
                Send to the studio
              </button>
            </div>
          </form>
        </div>
      </div>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <StudioWork />
    </WorkspacePage>
  );
}
