"use client";

import { use, useRef, useState } from "react";
import { EvidenceForm, EvidenceSummary, ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { EmptyState, Messages, Select, useAction, useApi } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { KIND_NAMES, type Evidence } from "@/lib/proof";

const ALLOWED = ["application/pdf", "image/png", "image/jpeg", "text/plain", "text/csv"];

function Item({
  e,
  canEdit,
  targets,
  onChanged,
}: {
  e: Evidence;
  canEdit: boolean;
  targets: { type: string; id: string; name: string }[];
  onChanged: (e?: Evidence) => void;
}) {
  const ws = useWs();
  const act = useAction();
  const [editing, setEditing] = useState(false);
  const [target, setTarget] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const url = `/api/ws/${ws.slug}/proof/evidence/${e.id}`;
  const call = (path: string, init: { method?: string; body?: unknown }, msg?: string) =>
    act.run(async () => onChanged(await api<Evidence>(`${url}${path}`, init)), msg);

  const upload = (f: File) =>
    act.run(async () => {
      if (f.size > 10 * 1024 * 1024)
        throw new ApiFailure(413, "too_large", "Files can be up to 10 MB.");
      const res = await fetch(`${url}/file?name=${encodeURIComponent(f.name)}`, {
        method: "POST",
        headers: { "content-type": ALLOWED.includes(f.type) ? f.type : "application/octet-stream" },
        body: f,
      });
      const d = await res.json().catch(() => null);
      if (!res.ok)
        throw new ApiFailure(
          res.status,
          d?.error ?? "error",
          d?.message ?? "We couldn't upload that file.",
        );
      if (file.current) file.current.value = "";
      onChanged(d as Evidence);
    }, "Attached.");
  const open = () =>
    act.run(async () => {
      const { url: u } = await api<{ url: string }>(
        `/api/orgs/${ws.slug}/files/${e.file!.id}/link`,
      );
      window.location.assign(u);
    });

  if (editing)
    return (
      <div className="pb-card">
        <h3 style={{ marginTop: 0 }}>Change “{e.title}”</h3>
        <EvidenceForm
          initial={e}
          onSaved={(x) => {
            setEditing(false);
            onChanged(x);
          }}
          onCancel={() => setEditing(false)}
        />
      </div>
    );
  const linkable = targets.filter((t) => !e.links.some((l) => l.targetId === t.id));
  return (
    <div className="pb-card">
      <EvidenceSummary e={e} />
      {e.file && (
        <p style={{ margin: "8px 0 0" }}>
          <button type="button" className="pb-link-button" onClick={() => void open()}>
            Open {e.file.filename}
          </button>
        </p>
      )}
      {canEdit && !e.archived && (
        <details style={{ marginTop: 8 }}>
          <summary
            className="pb-link-button"
            style={{ display: "inline-flex", alignItems: "center" }}
          >
            Change, attach or tie it to a program
          </summary>
          <div className="pb-stack" style={{ marginTop: 8 }}>
            <div className="pb-row">
              <button
                type="button"
                className="pb-button pb-button--quiet"
                onClick={() => setEditing(true)}
              >
                Edit
              </button>
              {e.autoMetric && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  disabled={act.busy}
                  onClick={() =>
                    void call("/recount", { body: { reset: e.valueEdited } }, "Counted again.")
                  }
                >
                  {e.valueEdited ? "Use our count again" : "Count again now"}
                </button>
              )}
              {!e.verified && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  disabled={act.busy}
                  onClick={() =>
                    void call(
                      "",
                      { method: "PATCH", body: { verified: true } },
                      "Marked as checked.",
                    )
                  }
                >
                  Mark as checked
                </button>
              )}
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() =>
                  void call("", { method: "PATCH", body: { archived: true } }, "Archived.")
                }
              >
                Archive
              </button>
            </div>
            <div className="pb-field">
              <label htmlFor={`f-${e.id}`}>
                {e.file ? "Replace the attached file" : "Attach the document"}
              </label>
              <span className="pb-hint" id={`f-${e.id}-h`}>
                PDF, image or text, up to 10 MB. Keep tax returns in your tax software.
              </span>
              <input
                ref={file}
                id={`f-${e.id}`}
                type="file"
                className="pb-input"
                accept={ALLOWED.join(",")}
                aria-describedby={`f-${e.id}-h`}
                onChange={(ev) => {
                  const f = ev.target.files?.[0];
                  if (f) void upload(f);
                }}
              />
            </div>
            {e.links.length > 0 && (
              <ul className="pb-list">
                {e.links.map((l) => (
                  <li key={l.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                    <span>Tied to {l.name}</span>
                    <button
                      type="button"
                      className="pb-link-button"
                      disabled={act.busy}
                      onClick={() => void call(`/links/${l.id}`, { method: "DELETE" }, "Untied.")}
                    >
                      Untie {l.name}
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {linkable.length > 0 && (
              <div className="pb-row" style={{ alignItems: "flex-end" }}>
                <Select
                  label={e.autoMetric ? "Count only from" : "Tie it to"}
                  hint={
                    e.autoMetric ? "Narrow the count to one pipeline, event or service." : undefined
                  }
                  value={target}
                  onChange={(ev) => setTarget(ev.target.value)}
                >
                  <option value="">Choose…</option>
                  {linkable.map((t) => (
                    <option key={t.id} value={`${t.type}:${t.id}`}>
                      {t.name} ({t.type})
                    </option>
                  ))}
                </Select>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  disabled={!target || act.busy}
                  onClick={() => {
                    const [targetType, targetId] = target.split(":");
                    void call("/links", { body: { targetType, targetId } }, "Tied.").then(() =>
                      setTarget(""),
                    );
                  }}
                >
                  Tie it
                </button>
              </div>
            )}
          </div>
        </details>
      )}
      {canEdit && e.archived && (
        <button
          type="button"
          className="pb-link-button"
          disabled={act.busy}
          onClick={() => void call("", { method: "PATCH", body: { archived: false } }, "Restored.")}
        >
          Put it back in the vault
        </button>
      )}
      <Messages error={act.error} done={act.done} />
    </div>
  );
}

function Vault() {
  const ws = useWs();
  const { data: o, error, allowed } = useProof();
  const [archived, setArchived] = useState(false);
  const [kind, setKind] = useState("");
  const [adding, setAdding] = useState(false);
  const [added, setAdded] = useState<string | null>(null);
  const list = useApi<{ evidence: Evidence[] }>(
    o?.modules.vault ? `/api/ws/${ws.slug}/proof/evidence${archived ? "?archived=1" : ""}` : null,
  );
  const targets = useApi<{ targets: { type: string; id: string; name: string }[] }>(
    o?.canEdit && o.modules.vault ? `/api/ws/${ws.slug}/proof/link-targets` : null,
  );
  const shown = (list.data?.evidence ?? []).filter(
    (e) => (!kind || e.kind === kind) && e.archived === archived,
  );
  return (
    <ProofFrame overview={o} error={error} allowed={allowed}>
      <h1>Evidence vault</h1>
      <p className="pb-muted" style={{ maxWidth: 680 }}>
        Results, documents, permits, insurance and stories. Figures marked “counted” come from your
        workspace and say exactly how; you can correct them, and we keep our count beside yours.
      </p>
      {o?.canEdit && (
        <div style={{ margin: "16px 0" }}>
          {adding ? (
            <div className="pb-card">
              <h2 style={{ marginTop: 0 }}>Add evidence</h2>
              <EvidenceForm
                onSaved={(e) => {
                  setAdding(false);
                  setAdded(`Added “${e.title}”.`);
                  void list.reload();
                }}
                onCancel={() => setAdding(false)}
              />
            </div>
          ) : (
            <button
              type="button"
              className="pb-button pb-button--accent"
              onClick={() => {
                setAdding(true);
                setAdded(null);
              }}
            >
              Add evidence
            </button>
          )}
          <Messages error={null} done={added} />
        </div>
      )}
      <div className="pb-row" style={{ alignItems: "flex-end", marginBottom: 16 }}>
        <Select label="Show" value={kind} onChange={(e) => setKind(e.target.value)}>
          <option value="">Every kind</option>
          {Object.entries(KIND_NAMES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <button
          type="button"
          className="pb-button pb-button--quiet"
          onClick={() => setArchived((a) => !a)}
          aria-pressed={archived}
        >
          {archived ? "Back to the vault" : "Show archived"}
        </button>
      </div>
      {list.error && <Messages error={list.error.message} done={null} />}
      {list.data &&
        (shown.length ? (
          <ul className="pb-list pb-stack" aria-label="Evidence">
            {shown.map((e) => (
              <li key={e.id}>
                <Item
                  e={e}
                  canEdit={!!o?.canEdit}
                  targets={targets.data?.targets ?? []}
                  onChanged={() => void list.reload()}
                />
              </li>
            ))}
          </ul>
        ) : (
          <EmptyState title={archived ? "Nothing archived" : "Nothing here yet"}>
            {archived
              ? "Archived evidence shows here."
              : "Add your first result, document or story."}
          </EmptyState>
        ))}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Vault />
    </WorkspacePage>
  );
}
