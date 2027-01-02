"use client";

import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Suspense, use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Checkbox,
  EmptyState,
  Field,
  Messages,
  Select,
  useAction,
  useApi,
  PageHead,
} from "@/components/ui";
import { api } from "@/lib/api";
import type { Assignee, ContactRow } from "@/lib/types";

interface Tag {
  id: string;
  name: string;
}
interface Segment {
  id: string;
  name: string;
  filters: { q?: string; tags?: string[]; assigned?: string };
  shared: boolean;
  mine: boolean;
}

const PAGE = 50;

function NewContact({ onCreated }: { onCreated: (id: string) => void }) {
  const ws = useWs();
  const [open, setOpen] = useState(false);
  const [f, setF] = useState({ firstName: "", lastName: "", email: "", phone: "", isMinor: false });
  const act = useAction();
  if (!open)
    return (
      <button type="button" className="pb-button pb-button--accent" onClick={() => setOpen(true)}>
        Add a {ws.labels.contact.toLowerCase()}
      </button>
    );
  return (
    <form
      className="pb-card pb-stack"
      aria-labelledby="new-contact"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          const r = await api<{ id: string }>(`/api/orgs/${ws.slug}/contacts`, {
            body: {
              firstName: f.firstName,
              lastName: f.lastName,
              isMinor: f.isMinor,
              ...(f.isMinor ? {} : { email: f.email || null, phone: f.phone || null }),
            },
          });
          onCreated(r.id);
        });
      }}
    >
      <h2 id="new-contact">New {ws.labels.contact.toLowerCase()}</h2>
      <div className="pb-grid">
        <Field
          label="First name"
          value={f.firstName}
          onChange={(e) => setF({ ...f, firstName: e.target.value })}
          autoComplete="off"
        />
        <Field
          label="Last name"
          value={f.lastName}
          onChange={(e) => setF({ ...f, lastName: e.target.value })}
          autoComplete="off"
        />
      </div>
      <Checkbox
        label="This person is under 18"
        hint="Minors never get accounts. We keep only their name; reach them through a guardian."
        checked={f.isMinor}
        onChange={(e) => setF({ ...f, isMinor: e.target.checked })}
      />
      {!f.isMinor && (
        <div className="pb-grid">
          <Field
            label="Email"
            type="email"
            value={f.email}
            onChange={(e) => setF({ ...f, email: e.target.value })}
            autoComplete="off"
          />
          <Field
            label="Phone"
            type="tel"
            value={f.phone}
            onChange={(e) => setF({ ...f, phone: e.target.value })}
            autoComplete="off"
          />
        </div>
      )}
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button" disabled={act.busy}>
          Save {ws.labels.contact.toLowerCase()}
        </button>
        <button type="button" className="pb-button pb-button--quiet" onClick={() => setOpen(false)}>
          Cancel
        </button>
      </div>
    </form>
  );
}

function Contacts() {
  const ws = useWs();
  const router = useRouter();
  const params = useSearchParams();
  const q = params.get("q") ?? "";
  const tag = params.get("tag") ?? "";
  const assigned = params.get("assigned") ?? "";
  const segment = params.get("segment") ?? "";
  const offset = Number(params.get("offset") ?? 0);
  const [search, setSearch] = useState(q);
  const qs = new URLSearchParams();
  if (q) qs.set("q", q);
  if (tag) qs.set("tag", tag);
  if (assigned) qs.set("assigned", assigned);
  if (segment) qs.set("segment", segment);
  qs.set("limit", String(PAGE));
  qs.set("offset", String(offset));
  const list = useApi<{ total: number; contacts: ContactRow[] }>(
    `/api/orgs/${ws.slug}/contacts?${qs}`,
  );
  const tags = useApi<Tag[]>(`/api/orgs/${ws.slug}/tags`);
  const segments = useApi<Segment[]>(`/api/orgs/${ws.slug}/segments`);
  const assignees = useApi<Assignee[]>(ws.manage ? `/api/orgs/${ws.slug}/assignees` : null);
  const [segName, setSegName] = useState("");
  const act = useAction();

  const go = (next: Record<string, string>) => {
    const p = new URLSearchParams(params.toString());
    for (const [k, v] of Object.entries(next)) {
      if (v) p.set(k, v);
      else p.delete(k);
    }
    if (!("offset" in next)) p.delete("offset");
    router.replace(`${ws.base}/contacts?${p}`);
  };
  const filtered = Boolean(q || tag || assigned);
  const who = (id: string | null) => assignees.data?.find((a) => a.id === id)?.name;

  return (
    <>
      <PageHead
        title={ws.labels.contacts}
        actions={
          <>
            {ws.manage && (
              <Link className="pb-button pb-button--quiet" href={`${ws.base}/contacts/duplicates`}>
                Possible duplicates
              </Link>
            )}
            {ws.role !== "volunteer" && (
              <NewContact onCreated={(id) => router.push(`${ws.base}/contacts/${id}`)} />
            )}
          </>
        }
      >
        {ws.manage
          ? "Everyone you serve, and what you know about them."
          : "The people assigned to you."}
      </PageHead>
      <form
        role="search"
        className="pb-grid pb-card d-teal"
        style={{ alignItems: "end" }}
        onSubmit={(e) => {
          e.preventDefault();
          go({ q: search.trim(), segment: "" });
        }}
      >
        <Field
          label="Search"
          hint="Name, email or phone"
          type="search"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <Select label="Tag" value={tag} onChange={(e) => go({ tag: e.target.value, segment: "" })}>
          <option value="">Any tag</option>
          {tags.data?.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </Select>
        {ws.manage && (
          <Select
            label="Assigned to"
            value={assigned}
            onChange={(e) => go({ assigned: e.target.value, segment: "" })}
          >
            <option value="">Anyone</option>
            <option value="me">Me</option>
            <option value="none">No one</option>
            {assignees.data?.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </Select>
        )}
        <Select
          label="Saved list"
          value={segment}
          onChange={(e) => go({ segment: e.target.value, q: "", tag: "", assigned: "" })}
        >
          <option value="">None</option>
          {segments.data?.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
              {s.shared && !s.mine ? " (shared)" : ""}
            </option>
          ))}
        </Select>
        <div className="pb-row">
          <button type="submit" className="pb-button">
            Search
          </button>
          {(filtered || segment) && (
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => {
                setSearch("");
                router.replace(`${ws.base}/contacts`);
              }}
            >
              Clear
            </button>
          )}
        </div>
      </form>
      {filtered && (
        <form
          className="pb-row"
          style={{ alignItems: "end", marginTop: 12 }}
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(async () => {
              await api(`/api/orgs/${ws.slug}/segments`, {
                body: {
                  name: segName,
                  shared: ws.manage,
                  filters: {
                    ...(q ? { q } : {}),
                    ...(tag ? { tags: [tag] } : {}),
                    ...(assigned ? { assigned } : {}),
                  },
                },
              });
              setSegName("");
              await segments.reload();
            }, "Saved. Find it under Saved list.");
          }}
        >
          <Field
            label="Save this search as a list"
            value={segName}
            onChange={(e) => setSegName(e.target.value)}
          />
          <button
            type="submit"
            className="pb-button pb-button--quiet"
            disabled={!segName.trim() || act.busy}
          >
            Save list
          </button>
        </form>
      )}
      <Messages error={act.error ?? list.error?.message ?? null} done={act.done} />
      <div style={{ marginTop: 24 }} aria-live="polite">
        {list.data && (
          <p className="pb-muted">
            {list.data.total}{" "}
            {list.data.total === 1
              ? ws.labels.contact.toLowerCase()
              : ws.labels.contacts.toLowerCase()}
          </p>
        )}
        {list.data?.contacts.length === 0 && (
          <EmptyState title="No one here yet">
            {filtered
              ? "Try a different search."
              : "People who reach out through your forms will show here."}
          </EmptyState>
        )}
        {!!list.data?.contacts.length && (
          <table className="pb-table pb-table--stack">
            <thead>
              <tr>
                <th scope="col">Name</th>
                <th scope="col">Email</th>
                <th scope="col">Phone</th>
                <th scope="col">Tags</th>
                {ws.manage && <th scope="col">Assigned</th>}
              </tr>
            </thead>
            <tbody>
              {list.data.contacts.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`${ws.base}/contacts/${c.id}`}>{c.name}</Link>
                    {c.isMinor && (
                      <span className="pb-badge" style={{ marginLeft: 8 }}>
                        Minor
                      </span>
                    )}
                    {c.hasPortalAccess && (
                      <span className="pb-badge pb-badge--shared" style={{ marginLeft: 8 }}>
                        Portal
                      </span>
                    )}
                  </td>
                  <td data-label="Email">{c.email ?? "—"}</td>
                  <td data-label="Phone">{c.phone ?? "—"}</td>
                  <td data-label="Tags">{c.tags?.map((t) => t.name).join(", ") || "—"}</td>
                  {ws.manage && <td data-label="Assigned">{who(c.assignedTo) ?? "—"}</td>}
                </tr>
              ))}
            </tbody>
          </table>
        )}
        {list.data && list.data.total > PAGE && (
          <nav aria-label="Pages" className="pb-row" style={{ marginTop: 16 }}>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={offset === 0}
              onClick={() => go({ offset: String(Math.max(0, offset - PAGE)) })}
            >
              Previous
            </button>
            <span>
              {offset + 1}–{Math.min(offset + PAGE, list.data.total)} of {list.data.total}
            </span>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={offset + PAGE >= list.data.total}
              onClick={() => go({ offset: String(offset + PAGE) })}
            >
              Next
            </button>
          </nav>
        )}
      </div>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Suspense>
        <Contacts />
      </Suspense>
    </WorkspacePage>
  );
}
