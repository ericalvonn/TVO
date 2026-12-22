"use client";

import Link from "next/link";
import { use, useState } from "react";
import { Files, NoteForm, Timeline, type Activity, type FileRow } from "@/components/Records";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Field,
  Messages,
  Select,
  TextArea,
  formatDate,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import type { Assignee, Item, Pipeline } from "@/lib/types";

interface Detail {
  item: Item;
  pipeline: Pipeline;
  timeline: Activity[];
  submissions: {
    id: string;
    form: string;
    at: string;
    consents: { channel: string; granted: boolean; wording: string }[];
    answers: { key: string; label: string; value: unknown }[];
  }[];
  files: FileRow[];
  can: { manage: boolean; edit: boolean; shareNotes: boolean };
}

const show = (v: unknown) =>
  Array.isArray(v) ? v.join(", ") : typeof v === "boolean" ? (v ? "Yes" : "No") : String(v ?? "");

function ItemPage({ refId }: { refId: string }) {
  const ws = useWs();
  const { data: d, error, reload } = useApi<Detail>(`/api/orgs/${ws.slug}/items/${refId}`);
  const assignees = useApi<Assignee[]>(ws.manage ? `/api/orgs/${ws.slug}/assignees` : null);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState({ title: "", description: "", dueOn: "", priority: "normal" });
  const act = useAction();

  if (error)
    return (
      <Alert kind="error">
        {error.status === 404
          ? `We couldn't find that ${ws.labels.item.toLowerCase()}, or it isn't assigned to you.`
          : error.message}
      </Alert>
    );
  if (!d) return <p role="status">Loading…</p>;
  const i = d.item;
  const patch = (body: Record<string, unknown>, msg: string) =>
    void act.run(async () => {
      const r = await api<{ emailed?: boolean }>(`/api/orgs/${ws.slug}/items/${i.ref}`, {
        method: "PATCH",
        body,
      });
      await reload();
      if (r.emailed) return `${msg} ${i.contact?.name ?? "They"} got an email with the new status.`;
      return msg;
    });
  const stage = d.pipeline.stages.find((s) => s.id === i.stageId);

  return (
    <>
      <p>
        <Link href={`${ws.base}/items`}>← All {ws.labels.items.toLowerCase()}</Link>
      </p>
      <p className="pb-eyebrow" style={{ margin: 0 }}>
        {i.ref}
      </p>
      <h1>{i.title}</h1>
      <div aria-live="polite">
        <Messages error={act.error} done={act.done} />
      </div>
      <div className="pb-split" style={{ marginTop: 16 }}>
        <div className="pb-stack">
          <section className="pb-card" aria-labelledby="h-about">
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <h2 id="h-about" style={{ margin: 0 }}>
                About this {ws.labels.item.toLowerCase()}
              </h2>
              {d.can.edit && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  aria-expanded={editing}
                  onClick={() => {
                    setDraft({
                      title: i.title,
                      description: i.description ?? "",
                      dueOn: i.dueOn ?? "",
                      priority: i.priority,
                    });
                    setEditing(!editing);
                  }}
                >
                  {editing ? "Close" : "Edit"}
                </button>
              )}
            </div>
            {editing ? (
              <form
                className="pb-stack"
                style={{ marginTop: 12 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  patch(
                    {
                      title: draft.title,
                      description: draft.description || null,
                      dueOn: draft.dueOn || null,
                      priority: draft.priority,
                    },
                    "Saved.",
                  );
                  setEditing(false);
                }}
              >
                <Field
                  label="Title"
                  value={draft.title}
                  onChange={(e) => setDraft({ ...draft, title: e.target.value })}
                />
                <TextArea
                  label="Details"
                  value={draft.description}
                  onChange={(e) => setDraft({ ...draft, description: e.target.value })}
                />
                <div className="pb-grid">
                  <Field
                    label="Due"
                    type="date"
                    value={draft.dueOn}
                    onChange={(e) => setDraft({ ...draft, dueOn: e.target.value })}
                  />
                  <Select
                    label="Priority"
                    value={draft.priority}
                    onChange={(e) => setDraft({ ...draft, priority: e.target.value })}
                  >
                    <option value="low">Low</option>
                    <option value="normal">Normal</option>
                    <option value="high">High</option>
                    <option value="urgent">Urgent</option>
                  </Select>
                </div>
                <div>
                  <button type="submit" className="pb-button">
                    Save changes
                  </button>
                </div>
              </form>
            ) : (
              <>
                <p style={{ whiteSpace: "pre-wrap", margin: "12px 0" }}>
                  {i.description || <span className="pb-muted">No details.</span>}
                </p>
                <p className="pb-muted" style={{ margin: 0 }}>
                  Priority: {i.priority}
                  {i.dueOn ? ` · Due ${i.dueOn}` : ""} · Opened {formatDate(i.createdAt)}
                  {i.source === "form" ? " from a website form" : ""}
                </p>
              </>
            )}
          </section>
          {d.submissions.map((sub) => (
            <section key={sub.id} className="pb-card" aria-label={`Answers to ${sub.form}`}>
              <h2>What they told us</h2>
              <p className="pb-muted">
                {sub.form} · {formatDate(sub.at)}
              </p>
              <dl style={{ margin: 0 }}>
                {sub.answers.map((a) => (
                  <div key={a.key} style={{ marginBottom: 8 }}>
                    <dt style={{ fontWeight: 700 }}>{a.label}</dt>
                    <dd style={{ margin: 0, whiteSpace: "pre-wrap" }}>{show(a.value) || "—"}</dd>
                  </div>
                ))}
              </dl>
              {sub.consents.length > 0 && (
                <p className="pb-muted" style={{ margin: "8px 0 0", fontSize: "0.875rem" }}>
                  Permission:{" "}
                  {sub.consents
                    .map(
                      (c) =>
                        `${c.channel === "sms" ? "texts" : "email"} ${c.granted ? "yes" : "no"}`,
                    )
                    .join(", ")}
                </p>
              )}
            </section>
          ))}
          <section className="pb-card" aria-labelledby="h-tl">
            <h2 id="h-tl">Notes and updates</h2>
            <NoteForm
              path={`/api/orgs/${ws.slug}/items/${i.ref}/notes`}
              canShare={d.can.shareNotes && !!i.contact}
              sharedHint={`${i.contact?.name ?? "They"} will see it in their portal if they have access.`}
              onSaved={() => void reload()}
            />
            {ws.role === "volunteer" && (
              <p className="pb-muted" style={{ fontSize: "0.875rem" }}>
                Your notes go to the team. A staff member shares updates with the person.
              </p>
            )}
            <div style={{ marginTop: 16 }}>
              <Timeline activities={d.timeline} onChanged={() => void reload()} />
            </div>
          </section>
        </div>
        <div className="pb-stack">
          <section className="pb-card" aria-labelledby="h-status">
            <h2 id="h-status">Status</h2>
            {d.can.edit ? (
              <Select
                label="Stage"
                value={i.stageId}
                onChange={(e) => patch({ stageId: e.target.value }, "Status updated.")}
              >
                {d.pipeline.stages.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </Select>
            ) : (
              <p style={{ margin: 0 }}>{i.stageName}</p>
            )}
            {stage && (
              <p className="pb-muted" style={{ fontSize: "0.875rem", margin: "8px 0 0" }}>
                In the portal this shows as &ldquo;{stage.portalLabel}&rdquo;.
                {d.pipeline.stages.some((s) => s.notifyContact)
                  ? " Moving it emails them the new status."
                  : ""}
              </p>
            )}
          </section>
          <section className="pb-card" aria-labelledby="h-who">
            <h2 id="h-who">People</h2>
            <p style={{ margin: "0 0 12px" }}>
              {ws.labels.contact}:{" "}
              {i.contact ? (
                <Link href={`${ws.base}/contacts/${i.contact.id}`}>{i.contact.name}</Link>
              ) : (
                "None"
              )}
            </p>
            {ws.manage ? (
              <Select
                label="Assigned to"
                value={i.assignedTo ?? ""}
                onChange={(e) => patch({ assignedTo: e.target.value || null }, "Assignment saved.")}
              >
                <option value="">No one yet</option>
                {assignees.data?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            ) : (
              <p style={{ margin: 0 }}>Assigned to: {i.assigneeName ?? "No one yet"}</p>
            )}
          </section>
          <section className="pb-card" aria-labelledby="h-files">
            <h2 id="h-files">Files</h2>
            <Files
              files={d.files}
              attach={{ item: i.ref }}
              canUpload={d.can.edit}
              onChanged={() => void reload()}
            />
          </section>
          {d.can.manage && !i.archived && (
            <button
              type="button"
              className="pb-button pb-button--danger"
              onClick={() => confirm(`Archive ${i.ref}?`) && patch({ archived: true }, "Archived.")}
            >
              Archive {i.ref}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; ref: string }> }) {
  const { slug, ref } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <ItemPage refId={ref} />
    </WorkspacePage>
  );
}
