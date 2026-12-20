"use client";

import { useRef, useState } from "react";
import { api, ApiFailure } from "@/lib/api";
import { useWs } from "./Workspace";
import { Checkbox, EmptyState, Messages, TextArea, formatDate, useAction } from "./ui";

export interface Activity {
  id: string;
  kind: string;
  visibility: "internal" | "shared";
  sensitive: boolean;
  body: string;
  metadata: Record<string, unknown>;
  author: string | null;
  itemRef?: string | null;
  at: string;
}

export interface FileRow {
  id: string;
  filename: string;
  contentType: string;
  size: number;
  visibility: "internal" | "shared";
  at: string;
}

const KIND_LABEL: Record<string, string> = {
  note: "Note",
  status_change: "Status",
  email: "Email",
  submission: "Form",
  system: "Update",
  merge: "Merged",
  file: "File",
};

function Visibility({ a }: { a: Activity }) {
  if (a.sensitive)
    return <span className="pb-badge pb-badge--sensitive">Sensitive · team only</span>;
  if (a.visibility === "shared")
    return <span className="pb-badge pb-badge--shared">They can see this</span>;
  return <span className="pb-badge">Team only</span>;
}

export function Timeline({
  activities,
  onChanged,
  showItem,
}: {
  activities: Activity[];
  onChanged: () => void;
  showItem?: boolean;
}) {
  const ws = useWs();
  const act = useAction();
  if (!activities.length) return <EmptyState title="Nothing here yet" />;
  const change = (a: Activity, body: Record<string, unknown>, msg: string) =>
    void act.run(async () => {
      await api(`/api/orgs/${ws.slug}/activities/${a.id}`, { method: "PATCH", body });
      onChanged();
    }, msg);
  return (
    <>
      <Messages error={act.error} done={act.done} />
      <ol className="pb-timeline" style={{ marginTop: 8 }}>
        {activities.map((a) => (
          <li key={a.id}>
            <div className="pb-row" style={{ gap: 8 }}>
              <strong>{KIND_LABEL[a.kind] ?? a.kind}</strong>
              <Visibility a={a} />
              {showItem && a.itemRef && <a href={`${ws.base}/items/${a.itemRef}`}>{a.itemRef}</a>}
            </div>
            <p style={{ margin: "4px 0", whiteSpace: "pre-wrap" }}>{a.body}</p>
            <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
              {a.author ? `${a.author} · ` : ""}
              <time dateTime={a.at}>{formatDate(a.at)}</time>
            </p>
            {ws.manage && a.kind === "note" && (
              <div className="pb-row" style={{ gap: 4 }}>
                {!a.sensitive && a.visibility === "internal" && (
                  <button
                    type="button"
                    className="pb-link-button"
                    onClick={() =>
                      change(
                        a,
                        { visibility: "shared" },
                        "Shared. They can see it in their portal.",
                      )
                    }
                  >
                    Share with them
                  </button>
                )}
                {a.visibility === "shared" && (
                  <button
                    type="button"
                    className="pb-link-button"
                    onClick={() => change(a, { visibility: "internal" }, "Now team only.")}
                  >
                    Make team only
                  </button>
                )}
                {!a.sensitive && (
                  <button
                    type="button"
                    className="pb-link-button"
                    onClick={() =>
                      change(a, { sensitive: true, visibility: "internal" }, "Marked sensitive.")
                    }
                  >
                    Mark sensitive
                  </button>
                )}
              </div>
            )}
          </li>
        ))}
      </ol>
    </>
  );
}

export function NoteForm({
  path,
  canShare,
  sharedHint,
  onSaved,
}: {
  path: string;
  canShare: boolean;
  sharedHint: string;
  onSaved: () => void;
}) {
  const [body, setBody] = useState("");
  const [shared, setShared] = useState(false);
  const [sensitive, setSensitive] = useState(false);
  const act = useAction();
  return (
    <form
      className="pb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(
          async () => {
            await api(path, {
              body: { body, visibility: shared && !sensitive ? "shared" : "internal", sensitive },
            });
            setBody("");
            setShared(false);
            setSensitive(false);
            onSaved();
          },
          shared && !sensitive ? "Note added and shared." : "Note added for your team.",
        );
      }}
    >
      <TextArea
        label="Add a note"
        value={body}
        onChange={(e) => setBody(e.target.value)}
        rows={3}
      />
      <Checkbox
        label="Sensitive (housing, income, family situation)"
        hint="Sensitive notes always stay with your team. Viewing them is logged."
        checked={sensitive}
        onChange={(e) => {
          setSensitive(e.target.checked);
          if (e.target.checked) setShared(false);
        }}
      />
      {canShare && (
        <Checkbox
          label="Share this note with them"
          hint={sharedHint}
          checked={shared}
          disabled={sensitive}
          onChange={(e) => setShared(e.target.checked)}
        />
      )}
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={!body.trim() || act.busy}>
          Save note
        </button>
      </div>
    </form>
  );
}

const ALLOWED = ["application/pdf", "image/png", "image/jpeg", "text/plain", "text/csv"];

function size(n: number) {
  return n < 1024
    ? `${n} B`
    : n < 1048576
      ? `${Math.round(n / 1024)} KB`
      : `${(n / 1048576).toFixed(1)} MB`;
}

export function Files({
  files,
  attach,
  canUpload,
  onChanged,
}: {
  files: FileRow[];
  attach: { item?: string; contact?: string };
  canUpload: boolean;
  onChanged: () => void;
}) {
  const ws = useWs();
  const input = useRef<HTMLInputElement>(null);
  const [shared, setShared] = useState(false);
  const act = useAction();

  const upload = async (file: File) => {
    await act.run(async () => {
      if (file.size > 10 * 1024 * 1024)
        throw new ApiFailure(413, "too_large", "Files can be up to 10 MB.");
      const qs = new URLSearchParams({
        name: file.name,
        visibility: shared ? "shared" : "internal",
      });
      if (attach.item) qs.set("item", attach.item);
      if (attach.contact) qs.set("contact", attach.contact);
      const res = await fetch(`/api/orgs/${ws.slug}/files?${qs}`, {
        method: "POST",
        headers: {
          "content-type": ALLOWED.includes(file.type) ? file.type : "application/octet-stream",
        },
        body: file,
      });
      if (!res.ok) {
        const d = await res.json().catch(() => null);
        throw new ApiFailure(
          res.status,
          d?.error ?? "error",
          d?.message ?? "We couldn't upload that file.",
        );
      }
      if (input.current) input.current.value = "";
      onChanged();
    }, "Uploaded.");
  };
  const open = (f: FileRow) =>
    void act.run(async () => {
      const { url } = await api<{ url: string }>(`/api/orgs/${ws.slug}/files/${f.id}/link`);
      window.location.assign(url);
    });
  const patch = (f: FileRow, body: Record<string, unknown>, msg: string) =>
    void act.run(async () => {
      await api(`/api/orgs/${ws.slug}/files/${f.id}`, { method: "PATCH", body });
      onChanged();
    }, msg);

  return (
    <div className="pb-stack">
      {files.length ? (
        <ul className="pb-list">
          {files.map((f) => (
            <li key={f.id}>
              <button type="button" className="pb-link-button" onClick={() => open(f)}>
                {f.filename}
              </button>{" "}
              <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
                {size(f.size)} · {f.visibility === "shared" ? "they can see this" : "team only"}
              </span>
              {ws.manage && (
                <div className="pb-row" style={{ gap: 12 }}>
                  <button
                    type="button"
                    className="pb-link-button"
                    onClick={() =>
                      patch(
                        f,
                        { visibility: f.visibility === "shared" ? "internal" : "shared" },
                        f.visibility === "shared" ? "Now team only." : "Shared.",
                      )
                    }
                  >
                    {f.visibility === "shared" ? "Make team only" : "Share with them"}
                  </button>
                  <button
                    type="button"
                    className="pb-link-button"
                    style={{ color: "var(--pb-danger)" }}
                    onClick={() =>
                      confirm(`Remove ${f.filename}?`) && patch(f, { deleted: true }, "Removed.")
                    }
                  >
                    Remove<span className="pb-sr"> {f.filename}</span>
                  </button>
                </div>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="pb-muted" style={{ margin: 0 }}>
          No files.
        </p>
      )}
      {canUpload && (
        <div className="pb-stack">
          <div className="pb-field">
            <label htmlFor="file-upload">Upload a file</label>
            <span className="pb-hint" id="file-upload-hint">
              PDF, image or text, up to 10 MB. Never upload Social Security cards, tax returns or
              bank statements.
            </span>
            <input
              id="file-upload"
              ref={input}
              type="file"
              className="pb-input"
              aria-describedby="file-upload-hint"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void upload(f);
              }}
            />
          </div>
          {ws.manage && (
            <Checkbox
              label="Let them see the next file I upload"
              checked={shared}
              onChange={(e) => setShared(e.target.checked)}
            />
          )}
        </div>
      )}
      <Messages error={act.error} done={act.done} />
    </div>
  );
}
