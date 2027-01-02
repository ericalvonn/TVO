"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  EmptyState,
  Field,
  Messages,
  Select,
  formatDay,
  useAction,
  useApi,
  PageHead,
} from "@/components/ui";
import { api } from "@/lib/api";
import type { Item, Pipeline } from "@/lib/types";

function NewItem({
  pipeline,
  onCreated,
}: {
  pipeline: Pipeline;
  onCreated: (ref: string) => void;
}) {
  const ws = useWs();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const act = useAction();
  if (!open)
    return (
      <button type="button" className="pb-button pb-button--accent" onClick={() => setOpen(true)}>
        New {ws.labels.item.toLowerCase()}
      </button>
    );
  return (
    <form
      className="pb-card pb-stack"
      style={{ width: "100%" }}
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          const r = await api<{ ref: string }>(`/api/orgs/${ws.slug}/items`, {
            body: { title, description: description || null, pipelineId: pipeline.id },
          });
          onCreated(r.ref);
        });
      }}
    >
      <Field label="Short title" value={title} onChange={(e) => setTitle(e.target.value)} />
      <Field
        label="What's needed (optional)"
        value={description}
        onChange={(e) => setDescription(e.target.value)}
      />
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button" disabled={!title.trim() || act.busy}>
          Create {ws.labels.item.toLowerCase()}
        </button>
        <button type="button" className="pb-button pb-button--quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Items() {
  const ws = useWs();
  const router = useRouter();
  const params = useSearchParams();
  const view = params.get("view") === "list" ? "list" : "board";
  const assigned = params.get("assigned") ?? "";
  const status = params.get("status") ?? "open";
  const q = params.get("q") ?? "";
  const [search, setSearch] = useState(q);
  const pipelines = useApi<Pipeline[]>(`/api/orgs/${ws.slug}/pipelines`);
  const pipeline = pipelines.data?.find((p) => p.isDefault) ?? pipelines.data?.[0];
  const qs = new URLSearchParams({ status: view === "board" ? "all" : status });
  if (assigned) qs.set("assigned", assigned);
  if (q) qs.set("q", q);
  if (pipeline) qs.set("pipeline", pipeline.id);
  const items = useApi<Item[]>(pipeline ? `/api/orgs/${ws.slug}/items?${qs}` : null);
  const act = useAction();
  const go = (next: Record<string, string>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    router.replace(`${ws.base}/items?${p}`);
  };
  const canMove = ws.role !== "volunteer";
  const move = (i: Item, stageId: string) =>
    void act.run(async () => {
      const r = await api<{ emailed: boolean }>(`/api/orgs/${ws.slug}/items/${i.ref}`, {
        method: "PATCH",
        body: { stageId },
      });
      await items.reload();
      const st = pipeline?.stages.find((s) => s.id === stageId);
      return r.emailed
        ? `${i.ref} moved to ${st?.name}. ${i.contact?.name ?? "They"} got a status email.`
        : `${i.ref} moved to ${st?.name}.`;
    }, `${i.ref} moved.`);

  return (
    <>
      <PageHead
        title={ws.labels.items}
        actions={
          pipeline &&
          ws.role !== "volunteer" && (
            <NewItem
              pipeline={pipeline}
              onCreated={(ref) => router.push(`${ws.base}/items/${ref}`)}
            />
          )
        }
      >
        {ws.manage
          ? `Every ${ws.labels.item.toLowerCase()}, from the first ask to done.`
          : `The ${ws.labels.items.toLowerCase()} assigned to you.`}
      </PageHead>
      <form
        role="search"
        className="pb-grid pb-card d-teal"
        style={{ alignItems: "end" }}
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: search.trim() });
        }}
      >
        <Field
          label="Search"
          hint="Title or number, like R-12"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {ws.manage && (
          <Select
            label="Assigned to"
            value={assigned}
            onChange={(e) => go({ assigned: e.target.value })}
          >
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="none">No one yet</option>
          </Select>
        )}
        {view === "list" && (
          <Select label="Show" value={status} onChange={(e) => go({ status: e.target.value })}>
            <option value="open">Open</option>
            <option value="closed">Closed</option>
            <option value="all">All</option>
          </Select>
        )}
        <div className="pb-row" role="group" aria-label="View">
          <button type="submit" className="pb-button">
            Search
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            aria-pressed={view === "board"}
            onClick={() => go({ view: "" })}
            style={view === "board" ? { background: "var(--pb-cream)" } : undefined}
          >
            Board
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            aria-pressed={view === "list"}
            onClick={() => go({ view: "list" })}
            style={view === "list" ? { background: "var(--pb-cream)" } : undefined}
          >
            List
          </button>
        </div>
      </form>
      <div aria-live="polite" style={{ marginTop: 16 }}>
        <Messages error={act.error ?? items.error?.message ?? null} done={act.done} />
      </div>
      {items.data?.length === 0 && (
        <div style={{ marginTop: 16 }}>
          <EmptyState title={`No ${ws.labels.items.toLowerCase()} here`}>
            Requests from your website forms land here automatically.
          </EmptyState>
        </div>
      )}
      {pipeline && !!items.data?.length && view === "board" && (
        <div className="pb-board" style={{ marginTop: 16 }}>
          {pipeline.stages.map((st) => {
            const here = items.data!.filter((i) => i.stageId === st.id);
            return (
              <section key={st.id} className="pb-board__col" aria-labelledby={`col-${st.id}`}>
                <h2 id={`col-${st.id}`}>
                  <span>{st.name}</span>
                  <span
                    className="pb-muted"
                    aria-label={`${here.length} ${ws.labels.items.toLowerCase()}`}
                  >
                    {here.length}
                  </span>
                </h2>
                {here.map((i) => (
                  <article key={i.id} className="pb-board__card" aria-labelledby={`card-${i.id}`}>
                    <h3
                      id={`card-${i.id}`}
                      style={{
                        fontSize: "1rem",
                        fontFamily: "var(--pb-font-body)",
                        fontWeight: 700,
                      }}
                    >
                      <Link href={`${ws.base}/items/${i.ref}`}>
                        {i.ref} · {i.title}
                      </Link>
                    </h3>
                    <p className="pb-muted" style={{ margin: "0 0 8px", fontSize: "0.875rem" }}>
                      {i.contact?.name ?? "No contact"}
                      {" · "}
                      {i.assigneeName ?? "Unassigned"}
                      {i.dueOn ? ` · due ${formatDay(i.dueOn)}` : ""}
                    </p>
                    {canMove && (
                      <Select
                        label="Move to"
                        value={i.stageId}
                        onChange={(e) => move(i, e.target.value)}
                      >
                        {pipeline.stages.map((s) => (
                          <option key={s.id} value={s.id}>
                            {s.name}
                          </option>
                        ))}
                      </Select>
                    )}
                  </article>
                ))}
              </section>
            );
          })}
        </div>
      )}
      {!!items.data?.length && view === "list" && (
        <table className="pb-table pb-table--stack" style={{ marginTop: 16 }}>
          <thead>
            <tr>
              <th scope="col">{ws.labels.item}</th>
              <th scope="col">Status</th>
              <th scope="col">{ws.labels.contact}</th>
              <th scope="col">Assigned</th>
              <th scope="col">Due</th>
            </tr>
          </thead>
          <tbody>
            {items.data.map((i) => (
              <tr key={i.id}>
                <td>
                  <Link href={`${ws.base}/items/${i.ref}`}>
                    {i.ref} · {i.title}
                  </Link>
                </td>
                <td data-label="Status">{i.stageName}</td>
                <td data-label={ws.labels.contact}>{i.contact?.name ?? "—"}</td>
                <td data-label="Assigned">{i.assigneeName ?? "—"}</td>
                <td data-label="Due">{i.dueOn ? formatDay(i.dueOn) : "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Suspense>
        <Items />
      </Suspense>
    </WorkspacePage>
  );
}
