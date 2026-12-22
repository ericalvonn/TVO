"use client";

import Link from "next/link";
import { use, useState } from "react";
import { BlockEditor, type Block } from "@/components/Messaging";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, EmptyState, Field, Messages, formatDate, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";

interface Template {
  id: string;
  name: string;
  subject: string;
  preheader: string;
  blocks: Block[];
  updatedAt: string;
}

const blank = (): Omit<Template, "id" | "updatedAt"> => ({
  name: "",
  subject: "",
  preheader: "",
  blocks: [{ type: "paragraph", text: "Hi {{first_name|there}}," }],
});

function TemplateForm({ initial, onDone }: { initial: Template | null; onDone: () => void }) {
  const ws = useWs();
  const [t, setT] = useState(initial ?? blank());
  const act = useAction();
  const up = (p: Partial<Template>) => setT((x) => ({ ...x, ...p }));
  return (
    <form
      className="pb-card pb-stack"
      aria-label={initial ? `Edit template ${initial.name}` : "New template"}
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          const body = {
            name: t.name,
            subject: t.subject,
            preheader: t.preheader,
            blocks: t.blocks,
          };
          if (initial)
            await api(`/api/ws/${ws.slug}/templates/${initial.id}`, { method: "PUT", body });
          else await api(`/api/ws/${ws.slug}/templates`, { body });
          onDone();
        });
      }}
    >
      <h2 style={{ margin: 0 }}>{initial ? `Edit “${initial.name}”` : "New template"}</h2>
      <Field
        label="Template name"
        required
        maxLength={120}
        value={t.name}
        onChange={(e) => up({ name: e.target.value })}
      />
      <Field
        label="Subject line"
        maxLength={200}
        value={t.subject}
        onChange={(e) => up({ subject: e.target.value })}
      />
      <Field
        label="Preview text (shown after the subject in most inboxes)"
        maxLength={200}
        value={t.preheader}
        onChange={(e) => up({ preheader: e.target.value })}
      />
      <BlockEditor blocks={t.blocks} onChange={(b) => up({ blocks: b })} />
      <Messages error={act.error} done={act.done} />
      <div className="pb-row">
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Save template
        </button>
        <button type="button" className="pb-button pb-button--quiet" onClick={onDone}>
          Close without saving
        </button>
      </div>
    </form>
  );
}

function Templates() {
  const ws = useWs();
  const { data, error, reload } = useApi<{ templates: Template[] }>(`/api/ws/${ws.slug}/templates`);
  const [editing, setEditing] = useState<Template | "new" | null>(null);
  const act = useAction();
  if (error) return <Alert kind={error.status === 403 ? "info" : "error"}>{error.message}</Alert>;
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/campaigns`}>Back to email campaigns</Link>
      </p>
      <h1 style={{ margin: 0 }}>Email templates</h1>
      <p className="pb-muted" style={{ margin: 0 }}>
        A template is a starting point. Campaigns copy it, so changing a template never changes an
        email that already went out.
      </p>
      {editing ? (
        <TemplateForm
          key={editing === "new" ? "new" : editing.id}
          initial={editing === "new" ? null : editing}
          onDone={() => {
            setEditing(null);
            void reload();
          }}
        />
      ) : (
        <div>
          <button
            type="button"
            className="pb-button pb-button--accent"
            onClick={() => setEditing("new")}
          >
            Make a template
          </button>
        </div>
      )}
      <Messages error={act.error} done={act.done} />
      {data && !data.templates.length && (
        <EmptyState title="No templates yet">
          Make one for emails you send often, like monthly specials.
        </EmptyState>
      )}
      {data && data.templates.length > 0 && (
        <ul className="pb-list pb-card">
          {data.templates.map((t) => (
            <li key={t.id} className="pb-row" style={{ justifyContent: "space-between" }}>
              <div>
                <p style={{ margin: 0, fontWeight: 700 }}>{t.name}</p>
                <p className="pb-muted" style={{ margin: 0 }}>
                  {t.subject || "No subject"} · Updated {formatDate(t.updatedAt)}
                </p>
              </div>
              <div className="pb-row">
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => setEditing(t)}
                  aria-label={`Edit: ${t.name}`}
                >
                  Edit
                </button>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  aria-label={`Archive: ${t.name}`}
                  disabled={act.busy}
                  onClick={() =>
                    void act.run(async () => {
                      await api(`/api/ws/${ws.slug}/templates/${t.id}`, { method: "DELETE" });
                      await reload();
                      return `Archived “${t.name}”.`;
                    })
                  }
                >
                  Archive
                </button>
              </div>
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
      <Templates />
    </WorkspacePage>
  );
}
