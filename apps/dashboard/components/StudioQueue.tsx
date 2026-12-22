"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { STATUS, type WorkRequest } from "./Studio";
import {
  EmptyState,
  Field,
  Messages,
  formatDate,
  formatMinutes,
  formatMoney,
  useAction,
} from "./ui";

function RequestCard({
  r,
  showOrg,
  onChanged,
}: {
  r: WorkRequest;
  showOrg: boolean;
  onChanged: () => void;
}) {
  const [minutes, setMinutes] = useState(r.estimateMinutes ? String(r.estimateMinutes) : "");
  const [note, setNote] = useState(r.scopeNote ?? "");
  const [reason, setReason] = useState("");
  const act = useAction();
  const status = (next: string, msg: string) =>
    void act.run(async () => {
      await api(`/api/studio/work/${r.id}/status`, { body: { status: next, reason } });
      onChanged();
    }, msg);
  return (
    <li className="pb-stack">
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <strong>
          {showOrg && (
            <>
              <Link href={`/studio/orgs/${r.org.slug}/work`}>{r.org.name}</Link>:{" "}
            </>
          )}
          {r.title}
        </strong>
        <span className={`pb-badge${r.status === "requested" ? " pb-badge--warn" : ""}`}>
          {r.status === "awaiting_approval"
            ? "Waiting on client approval"
            : (STATUS[r.status] ?? r.status)}
        </span>
      </div>
      {r.details && <p style={{ margin: 0 }}>{r.details}</p>}
      <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
        {r.requestedBy ?? "Client"} · {formatDate(r.createdAt)}
        {r.estimateMinutes ? ` · estimate ${formatMinutes(r.estimateMinutes)}` : ""}
        {r.overage.estimatedMinutes
          ? ` · ${formatMinutes(r.overage.estimatedMinutes)} beyond plan (${formatMoney(r.overage.estimatedCents)})`
          : ""}
        {r.approval?.kind ? ` · approved: ${r.approval?.kind.replace(/_/g, " ")}` : ""}
      </p>
      {["requested", "awaiting_approval"].includes(r.status) && (
        <form
          className="pb-row"
          style={{ alignItems: "end" }}
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(async () => {
              const res = await api<{ status: string }>(`/api/studio/work/${r.id}/scope`, {
                body: { estimateMinutes: Number(minutes), note },
              });
              onChanged();
              return res.status === "approved"
                ? "Scoped. It fits their plan, so it's approved."
                : "Scoped. The client has been asked to approve the extra time.";
            });
          }}
        >
          <div style={{ width: 140 }}>
            <Field
              label="Estimate (minutes)"
              type="number"
              min={1}
              value={minutes}
              onChange={(e) => setMinutes(e.target.value)}
            />
          </div>
          <div style={{ flex: "1 1 220px" }}>
            <Field
              label="Scope note for the client"
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
          </div>
          <button type="submit" className="pb-button" disabled={!Number(minutes) || act.busy}>
            Save estimate
          </button>
        </form>
      )}
      {["approved", "in_progress", "requested", "awaiting_approval"].includes(r.status) && (
        <div className="pb-row" style={{ alignItems: "end" }}>
          {r.status === "approved" && (
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => status("in_progress", "Started.")}
            >
              Start work
            </button>
          )}
          {["approved", "in_progress"].includes(r.status) && (
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => status("done", "Marked done.")}
            >
              Mark done
            </button>
          )}
          <div style={{ flex: "1 1 200px" }}>
            <Field
              label="Reason (for declining)"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
            />
          </div>
          <button
            type="button"
            className="pb-button pb-button--danger"
            disabled={!reason.trim()}
            onClick={() => status("declined", "Declined.")}
          >
            Decline
          </button>
        </div>
      )}
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

export function StudioQueue({
  requests,
  showOrg,
  onChanged,
}: {
  requests: WorkRequest[];
  showOrg: boolean;
  onChanged: () => void;
}) {
  if (!requests.length) return <EmptyState title="No requests" />;
  return (
    <ul className="pb-list">
      {requests.map((r) => (
        <RequestCard key={r.id} r={r} showOrg={showOrg} onChanged={onChanged} />
      ))}
    </ul>
  );
}
