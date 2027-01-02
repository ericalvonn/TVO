"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import { Files, NoteForm, Timeline, type Activity, type FileRow } from "@/components/Records";
import { ContactConsents, ContactMessages } from "@/components/Messaging";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, Field, Messages, Select, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import type { Assignee, ContactRow } from "@/lib/types";

interface Contact extends ContactRow {
  firstName: string;
  lastName: string;
  organizationName: string;
  city: string | null;
  preferredLanguage: string | null;
  customFields: Record<string, unknown>;
  tags: { id: string; name: string }[];
  source: string;
  createdAt: string;
}
interface Detail {
  contact: Contact;
  relationships: {
    id: string;
    kind: string;
    note: string | null;
    direction: "of" | "has";
    other: { id: string; name: string };
  }[];
  items: { ref: string; title: string; stage: string; category: string; updatedAt: string }[];
  timeline: Activity[];
  files: FileRow[];
  consent: Record<string, { granted: boolean; wording: string; at: string } | null>;
  duplicates: { id: string; reason: string }[];
  can: { manage: boolean; invite: boolean };
}
interface CustomField {
  id: string;
  entity: string;
  key: string;
  label: string;
  type: string;
  options: string[];
}

const REL: Record<string, [string, string]> = {
  guardian: ["Guardian of", "Guardian"],
  household: ["Same household as", "Same household as"],
  emergency_contact: ["Emergency contact for", "Emergency contact"],
  other: ["Related to", "Related to"],
};

function EditContact({ c, onSaved }: { c: Contact; onSaved: () => void }) {
  const ws = useWs();
  const fields = useApi<CustomField[]>(`/api/orgs/${ws.slug}/custom-fields`);
  const [f, setF] = useState({
    firstName: c.firstName,
    lastName: c.lastName,
    email: c.email ?? "",
    phone: c.phone ?? "",
    city: c.city ?? "",
    preferredLanguage: c.preferredLanguage ?? "",
  });
  const [custom, setCustom] = useState<Record<string, unknown>>(c.customFields ?? {});
  const act = useAction();
  return (
    <form
      className="pb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(`/api/orgs/${ws.slug}/contacts/${c.id}`, {
            method: "PATCH",
            body: {
              firstName: f.firstName,
              lastName: f.lastName,
              city: f.city || null,
              preferredLanguage: f.preferredLanguage || null,
              ...(c.isMinor ? {} : { email: f.email || null, phone: f.phone || null }),
              customFields: custom,
            },
          });
          onSaved();
        }, "Saved.");
      }}
    >
      <div className="pb-grid">
        <Field
          label="First name"
          value={f.firstName}
          onChange={(e) => setF({ ...f, firstName: e.target.value })}
        />
        <Field
          label="Last name"
          value={f.lastName}
          onChange={(e) => setF({ ...f, lastName: e.target.value })}
        />
        {!c.isMinor && (
          <>
            <Field
              label="Email"
              type="email"
              value={f.email}
              onChange={(e) => setF({ ...f, email: e.target.value })}
            />
            <Field
              label="Phone"
              type="tel"
              value={f.phone}
              onChange={(e) => setF({ ...f, phone: e.target.value })}
            />
            <Field
              label="City"
              value={f.city}
              onChange={(e) => setF({ ...f, city: e.target.value })}
            />
          </>
        )}
        <Field
          label="Preferred language"
          value={f.preferredLanguage}
          onChange={(e) => setF({ ...f, preferredLanguage: e.target.value })}
        />
        {fields.data
          ?.filter((x) => x.entity === "contact")
          .map((x) =>
            x.type === "select" ? (
              <Select
                key={x.key}
                label={x.label}
                value={String(custom[x.key] ?? "")}
                onChange={(e) => setCustom({ ...custom, [x.key]: e.target.value || null })}
              >
                <option value="">Not set</option>
                {x.options.map((o) => (
                  <option key={o}>{o}</option>
                ))}
              </Select>
            ) : (
              <Field
                key={x.key}
                label={x.label}
                type={x.type === "number" ? "number" : x.type === "date" ? "date" : "text"}
                value={String(custom[x.key] ?? "")}
                onChange={(e) =>
                  setCustom({
                    ...custom,
                    [x.key]:
                      e.target.value === ""
                        ? null
                        : x.type === "number"
                          ? Number(e.target.value)
                          : e.target.value,
                  })
                }
              />
            ),
          )}
      </div>
      {c.isMinor && (
        <p className="pb-muted">
          This person is under 18, so we keep only their name. Reach them through their guardian.
        </p>
      )}
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy}>
          Save changes
        </button>
      </div>
    </form>
  );
}

function Relationships({ d, onChanged }: { d: Detail; onChanged: () => void }) {
  const ws = useWs();
  const [search, setSearch] = useState("");
  const [kind, setKind] = useState("guardian");
  const [direction, setDirection] = useState<"of" | "has">("has");
  const found = useApi<{ contacts: ContactRow[] }>(
    search.trim().length >= 2
      ? `/api/orgs/${ws.slug}/contacts?q=${encodeURIComponent(search.trim())}&limit=5`
      : null,
  );
  const act = useAction();
  const add = (otherId: string) =>
    void act.run(async () => {
      await api(`/api/orgs/${ws.slug}/contacts/${d.contact.id}/relationships`, {
        body: { otherId, kind, direction },
      });
      setSearch("");
      onChanged();
    }, "Connected.");
  return (
    <div className="pb-stack">
      {d.relationships.length ? (
        <ul className="pb-list">
          {d.relationships.map((r) => (
            <li key={r.id} className="pb-row" style={{ justifyContent: "space-between" }}>
              <span>
                {REL[r.kind]?.[r.direction === "of" ? 0 : 1] ?? r.kind}{" "}
                <Link href={`${ws.base}/contacts/${r.other.id}`}>{r.other.name}</Link>
              </span>
              {d.can.manage && (
                <button
                  type="button"
                  className="pb-link-button"
                  onClick={() =>
                    void act.run(async () => {
                      await api(`/api/orgs/${ws.slug}/relationships/${r.id}`, { method: "DELETE" });
                      onChanged();
                    }, "Removed.")
                  }
                >
                  Remove<span className="pb-sr"> connection to {r.other.name}</span>
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="pb-muted" style={{ margin: 0 }}>
          No connections yet.
        </p>
      )}
      {d.can.manage && (
        <details>
          <summary
            className="pb-link-button"
            style={{ display: "inline-flex", alignItems: "center" }}
          >
            Connect someone
          </summary>
          <div className="pb-stack" style={{ marginTop: 8 }}>
            <Select
              label="How they're connected"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
            >
              <option value="guardian">Guardian</option>
              <option value="household">Same household</option>
              <option value="emergency_contact">Emergency contact</option>
              <option value="other">Other</option>
            </Select>
            {kind !== "household" && (
              <Select
                label="Direction"
                value={direction}
                onChange={(e) => setDirection(e.target.value as "of" | "has")}
              >
                <option value="has">
                  The person I pick is {d.contact.name}&apos;s {kind.replace("_", " ")}
                </option>
                <option value="of">
                  {d.contact.name} is the {kind.replace("_", " ")} of the person I pick
                </option>
              </Select>
            )}
            <Field
              label="Find a person"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
            <ul className="pb-list" aria-live="polite">
              {found.data?.contacts
                .filter((x) => x.id !== d.contact.id)
                .map((x) => (
                  <li key={x.id}>
                    <button type="button" className="pb-link-button" onClick={() => add(x.id)}>
                      Connect {x.name}
                    </button>
                  </li>
                ))}
            </ul>
          </div>
        </details>
      )}
      <Messages error={act.error} done={act.done} />
    </div>
  );
}

function ContactPage({ id }: { id: string }) {
  const ws = useWs();
  const router = useRouter();
  const { data: d, error, reload } = useApi<Detail>(`/api/orgs/${ws.slug}/contacts/${id}`);
  const assignees = useApi<Assignee[]>(ws.manage ? `/api/orgs/${ws.slug}/assignees` : null);
  const [tagName, setTagName] = useState("");
  const [editing, setEditing] = useState(false);
  const act = useAction();

  if (error)
    return (
      <Alert kind="error">
        {error.status === 404
          ? "We couldn't find that person, or they aren't assigned to you."
          : error.message}
      </Alert>
    );
  if (!d) return <p role="status">Loading…</p>;
  const c = d.contact;
  const canEdit = d.can.manage || (ws.role === "staff" && c.assignedTo === ws.me.user.id);

  return (
    <>
      <p>
        <Link href={`${ws.base}/contacts`}>← All {ws.labels.contacts.toLowerCase()}</Link>
      </p>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h1 style={{ margin: 0 }}>{c.name}</h1>
        <div className="pb-row">
          {c.isMinor && <span className="pb-badge">Under 18</span>}
          {c.hasPortalAccess && (
            <span className="pb-badge pb-badge--shared">Has portal access</span>
          )}
        </div>
      </div>
      <Messages error={act.error} done={act.done} />
      <div className="pb-split" style={{ marginTop: 16 }}>
        <div className="pb-stack">
          <section className="pb-card" aria-labelledby="h-details">
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <h2 id="h-details" style={{ margin: 0 }}>
                Details
              </h2>
              {canEdit && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  aria-expanded={editing}
                  onClick={() => setEditing(!editing)}
                >
                  {editing ? "Close" : "Edit details"}
                </button>
              )}
            </div>
            {editing ? (
              <EditContact c={c} onSaved={() => void reload()} />
            ) : (
              <dl className="pb-grid" style={{ margin: "12px 0 0" }}>
                {[
                  ["Email", c.email],
                  ["Phone", c.phone],
                  ["City", c.city],
                  ["Preferred language", c.preferredLanguage],
                  ...Object.entries(c.customFields ?? {}).map(([k, v]) => [
                    k.replace(/_/g, " "),
                    v == null ? null : String(v),
                  ]),
                ].map(([k, v]) => (
                  <div key={String(k)}>
                    <dt
                      className="pb-muted"
                      style={{ fontSize: "0.875rem", textTransform: "capitalize" }}
                    >
                      {k}
                    </dt>
                    <dd style={{ margin: 0 }}>{v || "—"}</dd>
                  </div>
                ))}
              </dl>
            )}
          </section>
          <section className="pb-card" aria-labelledby="h-items">
            <h2 id="h-items">{ws.labels.items}</h2>
            {d.items.length ? (
              <ul className="pb-list">
                {d.items.map((i) => (
                  <li key={i.ref}>
                    <Link href={`${ws.base}/items/${i.ref}`}>
                      {i.ref} · {i.title}
                    </Link>{" "}
                    <span className="pb-badge">{i.stage}</span>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="pb-muted" style={{ margin: 0 }}>
                None yet.
              </p>
            )}
          </section>
          {ws.info.entitlements.modules.includes("messaging") && ws.role !== "volunteer" && (
            <section className="pb-card" aria-labelledby="h-messages">
              <h2 id="h-messages">Messages</h2>
              <ContactMessages contactId={c.id} />
            </section>
          )}
          <section className="pb-card" aria-labelledby="h-timeline">
            <h2 id="h-timeline">Timeline</h2>
            {ws.role !== "volunteer" && (
              <NoteForm
                path={`/api/orgs/${ws.slug}/contacts/${c.id}/notes`}
                canShare={c.hasPortalAccess}
                sharedHint="They'll see it in their portal."
                onSaved={() => void reload()}
              />
            )}
            <div style={{ marginTop: 16 }}>
              <Timeline activities={d.timeline} onChanged={() => void reload()} showItem />
            </div>
          </section>
        </div>
        <div className="pb-stack">
          {ws.manage && (
            <section className="pb-card" aria-labelledby="h-assign">
              <h2 id="h-assign">Who looks after them</h2>
              <Select
                label="Assigned to"
                value={c.assignedTo ?? ""}
                onChange={(e) =>
                  void act.run(async () => {
                    await api(`/api/orgs/${ws.slug}/contacts/${c.id}`, {
                      method: "PATCH",
                      body: { assignedTo: e.target.value || null },
                    });
                    await reload();
                  }, "Assignment saved.")
                }
              >
                <option value="">No one</option>
                {assignees.data?.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            </section>
          )}
          <section className="pb-card" aria-labelledby="h-tags">
            <h2 id="h-tags">Tags</h2>
            <ul className="pb-row" style={{ listStyle: "none", padding: 0, margin: 0 }}>
              {c.tags.map((t) => (
                <li
                  key={t.id}
                  className="pb-badge"
                  style={{ display: "inline-flex", alignItems: "center", gap: 4 }}
                >
                  {t.name}
                  {canEdit && (
                    <button
                      type="button"
                      className="pb-link-button"
                      style={{ minWidth: 44 }}
                      aria-label={`Remove tag ${t.name}`}
                      onClick={() =>
                        void act.run(async () => {
                          await api(`/api/orgs/${ws.slug}/contacts/${c.id}/tags/${t.id}`, {
                            method: "DELETE",
                          });
                          await reload();
                        })
                      }
                    >
                      ×
                    </button>
                  )}
                </li>
              ))}
              {!c.tags.length && <li className="pb-muted">No tags.</li>}
            </ul>
            {canEdit && (
              <form
                className="pb-row"
                style={{ alignItems: "end", marginTop: 12 }}
                onSubmit={(e) => {
                  e.preventDefault();
                  void act.run(async () => {
                    await api(`/api/orgs/${ws.slug}/contacts/${c.id}/tags`, {
                      body: { name: tagName },
                    });
                    setTagName("");
                    await reload();
                  });
                }}
              >
                <Field
                  label="Add a tag"
                  value={tagName}
                  onChange={(e) => setTagName(e.target.value)}
                />
                <button
                  type="submit"
                  className="pb-button pb-button--quiet"
                  disabled={!tagName.trim()}
                >
                  Add tag
                </button>
              </form>
            )}
          </section>
          <section className="pb-card" aria-labelledby="h-consent">
            <h2 id="h-consent">Permission to contact</h2>
            <ContactConsents contactId={c.id} />
          </section>
          <section className="pb-card" aria-labelledby="h-portal">
            <h2 id="h-portal">Portal</h2>
            {c.hasPortalAccess ? (
              <>
                <p>
                  They can sign in to see their {ws.labels.items.toLowerCase()} and updates you
                  share.
                </p>
                {ws.manage && (
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    disabled={act.busy}
                    onClick={() => {
                      if (
                        confirm(
                          "Email them a temporary password? Their current password stops working and they're signed out everywhere.",
                        )
                      )
                        void act.run(
                          () =>
                            api(`/api/orgs/${ws.slug}/contacts/${c.id}/temp-password`, {
                              body: {},
                            }).then(() => undefined),
                          "Temporary password sent.",
                        );
                    }}
                  >
                    Send a temporary password
                  </button>
                )}
              </>
            ) : d.can.invite ? (
              <>
                <p>
                  Invite them to see the status of their {ws.labels.items.toLowerCase()} online.
                </p>
                <button
                  type="button"
                  className="pb-button"
                  disabled={act.busy}
                  onClick={() =>
                    void act.run(async () => {
                      await api(`/api/orgs/${ws.slug}/contacts/${c.id}/portal-invite`, {
                        body: {},
                      });
                      await reload();
                    }, `Invitation sent to ${c.email}.`)
                  }
                >
                  Send portal invitation
                </button>
              </>
            ) : (
              <p className="pb-muted" style={{ margin: 0 }}>
                {c.isMinor
                  ? "People under 18 don't get accounts. Invite their guardian instead."
                  : !c.email
                    ? "Add an email address to invite them."
                    : "Your owner or manager can invite them."}
              </p>
            )}
          </section>
          <section className="pb-card" aria-labelledby="h-files">
            <h2 id="h-files">Files</h2>
            <Files
              files={d.files}
              attach={{ contact: c.id }}
              canUpload={canEdit}
              onChanged={() => void reload()}
            />
          </section>
          {d.can.manage && d.duplicates.length > 0 && (
            <section className="pb-card" aria-labelledby="h-dupes">
              <h2 id="h-dupes">Possible duplicates</h2>
              <ul className="pb-list">
                {d.duplicates.map((x) => (
                  <li key={x.id}>
                    <Link href={`${ws.base}/contacts/${x.id}`}>Open the other record</Link>{" "}
                    <span className="pb-muted">({x.reason})</span>
                    <div>
                      <button
                        type="button"
                        className="pb-button pb-button--quiet"
                        onClick={() =>
                          confirm(
                            `Merge the other record into ${c.name}? Its history moves here.`,
                          ) &&
                          void act.run(async () => {
                            await api(`/api/orgs/${ws.slug}/contacts/${c.id}/merge`, {
                              body: { mergeId: x.id },
                            });
                            await reload();
                          }, "Merged. Everything is on this record now.")
                        }
                      >
                        Merge into this record
                      </button>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="pb-card" aria-labelledby="h-rel">
            <h2 id="h-rel">Connections</h2>
            <Relationships d={d} onChanged={() => void reload()} />
          </section>
          {d.can.manage && (
            <button
              type="button"
              className="pb-button pb-button--danger"
              onClick={() =>
                confirm(`Archive ${c.name}? You can find them later under archived.`) &&
                void act.run(async () => {
                  await api(`/api/orgs/${ws.slug}/contacts/${c.id}`, {
                    method: "PATCH",
                    body: { archived: true },
                  });
                  router.push(`${ws.base}/contacts`);
                })
              }
            >
              Archive {c.name}
            </button>
          )}
        </div>
      </div>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <ContactPage id={id} />
    </WorkspacePage>
  );
}
