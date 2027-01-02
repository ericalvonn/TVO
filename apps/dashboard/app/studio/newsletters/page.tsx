"use client";

import { useRef, useState } from "react";
import { FilePick } from "@/components/FilePick";
import { EmailPreview } from "@/components/Messaging";
import { Shell } from "@/components/Shell";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  PageHead,
  Select,
  formatDate,
  formatDay,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { fileSize, openFile, type Brief, type Check, type SentFile } from "@/lib/newsletters";
import { SessionGate } from "@/lib/session";
import { upload } from "@/lib/upload";

interface Row {
  id: string;
  org: { slug: string; name: string };
  issue: string;
  title: string;
  campaignStatus: string | null;
  reviewNote: string | null;
  sentInAt: string | null;
  uploadedAt: string | null;
  deliveredAt: string | null;
  sendAt: string | null;
  sent: number;
}
interface Detail {
  id: string;
  issue: string;
  brief: Partial<Brief>;
  sentInAt: string | null;
  subject: string;
  preheader: string;
  checks: Check[];
  uploadedAt: string | null;
  deliveredAt: string | null;
  files: SentFile[];
}

const status = (n: Row) =>
  n.campaignStatus === "pending_approval"
    ? "Waiting for their approval"
    : n.campaignStatus === "draft"
      ? "They asked for a change"
      : n.campaignStatus === "scheduled"
        ? `Approved${n.sendAt ? `, goes out ${formatDate(n.sendAt)}` : ""}`
        : n.campaignStatus === "sending" || n.campaignStatus === "sent"
          ? `Sent to ${n.sent}`
          : n.uploadedAt
            ? "Uploaded, not sent to them yet"
            : "Ready to design";
const yours = (n: Row) => n.campaignStatus === "draft" || n.campaignStatus === null;

/** What the client wrote, in the order they wrote it. */
function Information({ d, base }: { d: Detail; base: string }) {
  const b = d.brief;
  const act = useAction();
  const part = (label: string, v?: string) =>
    v ? (
      <div>
        <dt className="pb-muted">{label}</dt>
        <dd style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{v}</dd>
      </div>
    ) : null;
  if (!d.sentInAt) return null;
  return (
    <section className="pb-card pb-stack" aria-labelledby="info-h">
      <h2 id="info-h" style={{ margin: 0 }}>
        What they sent
      </h2>
      <dl className="pb-stack" style={{ margin: 0 }}>
        {part("Send it by", b.sendBy && formatDay(b.sendBy))}
        {part("Main headline", b.title)}
        {part("Opening message", b.opening)}
        {part("Numbers", b.numbers?.map((n) => `${n.number} ${n.what}`).join("\n"))}
        {b.stories?.map((s, i) => (
          <div key={i}>
            <dt className="pb-muted">Story {i + 1}</dt>
            <dd style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              <strong>{s.headline}</strong>
              {"\n"}
              {s.words}
              {s.link && `\n${s.link}`}
            </dd>
          </div>
        ))}
        {part("Short news", b.news)}
        {part("Dates to remember", b.dates)}
        {part("Button", [b.button, b.buttonLink].filter(Boolean).join(" → "))}
        {part("Video", b.video)}
        {part("Branding", b.brand)}
      </dl>
      {d.files.length > 0 && (
        <div>
          <h3>Photos and files</h3>
          <ul className="pb-list">
            {d.files.map((f) => (
              <li key={f.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                <span style={{ overflowWrap: "anywhere" }}>
                  {f.name} <span className="pb-muted">{fileSize(f.bytes)}</span>
                </span>
                <button
                  type="button"
                  className="pb-textbutton"
                  onClick={() => void act.run(() => openFile(`${base}/files/${f.id}`))}
                >
                  Download<span className="pb-sr"> {f.name}</span>
                </button>
              </li>
            ))}
          </ul>
          <Messages error={act.error} done={null} />
        </div>
      )}
    </section>
  );
}

/** Upload, check, try and send one newsletter. */
function Work({
  slug,
  clients,
  row,
  d,
  onSaved,
}: {
  slug: string;
  clients: { slug: string; name: string }[];
  row: Row | null;
  d: Detail | null;
  onSaved: (slug: string, id: string) => Promise<void>;
}) {
  const [f, setF] = useState({
    client: slug,
    issue: d?.issue ?? "",
    subject: d?.subject || d?.brief.title || "",
    preheader: d?.preheader ?? "",
  });
  const act = useAction();
  const [preview, setPreview] = useState<{ html: string; subject: string; from: string } | null>(
    null,
  );
  const locked = row ? !yours(row) && row.campaignStatus !== "pending_approval" : false;
  const base = `/api/studio/orgs/${f.client}/newsletters`;
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF({ ...f, [k]: e.target.value });
  const bad = d?.checks.filter((c) => c.must && !c.ok) ?? [];
  const send = (files: File[]) => {
    if (!f.client) return act.setError("Choose the client.");
    if (!f.issue.trim()) return act.setError("Name the issue, like February.");
    if (!f.subject.trim()) return act.setError("Write the subject line.");
    void act.run(async () => {
      const r = await upload<{ id: string }>(
        `${base}/design?${new URLSearchParams({
          ...(d ? { id: d.id } : {}),
          issue: f.issue,
          subject: f.subject,
          preheader: f.preheader,
        })}`,
        files[0]!,
      );
      setPreview(null);
      await onSaved(f.client, r.id);
      return "Uploaded and checked. They can't see it until you send it for approval.";
    });
  };
  if (locked)
    return (
      <section className="pb-card">
        <h2>{status(row!)}</h2>
        <p style={{ margin: 0 }}>This one is approved, so it can&apos;t be changed.</p>
      </section>
    );
  return (
    <section className="pb-card pb-stack" aria-labelledby="up-h">
      <h2 id="up-h" style={{ margin: 0 }}>
        {d?.uploadedAt ? "Your design" : "Upload a finished newsletter"}
      </h2>
      {row?.campaignStatus === "draft" && row.reviewNote && (
        <Alert kind="info">They asked: {row.reviewNote}</Alert>
      )}
      <div className="pb-grid">
        <Select label="Client" value={f.client} disabled={Boolean(d)} onChange={set("client")}>
          <option value="">Choose a client</option>
          {clients.map((c) => (
            <option key={c.slug} value={c.slug}>
              {c.name}
            </option>
          ))}
        </Select>
        <Field
          label="Issue"
          placeholder="February"
          maxLength={120}
          value={f.issue}
          onChange={set("issue")}
        />
      </div>
      <Field
        label="Subject line"
        hint="Use {{first_name}} to greet each person by name."
        maxLength={200}
        value={f.subject}
        onChange={set("subject")}
      />
      <Field
        label="Preview text (optional)"
        hint="Shown after the subject in most inboxes."
        maxLength={200}
        value={f.preheader}
        onChange={set("preheader")}
      />
      <FilePick
        label={d?.uploadedAt ? "Upload a new version" : "Choose the file"}
        hint="One HTML file, or a ZIP with the HTML and its pictures. Up to 10 MB."
        accept=".html,.htm,.zip"
        busy={act.busy}
        onFiles={send}
      />
      <Messages error={act.error} done={act.done} />
      {d?.uploadedAt && (
        <>
          <div>
            <h3>What we checked</h3>
            <ul className="pb-list">
              {d.checks.map((c) => (
                <li key={c.what}>
                  <span className={`pb-badge${c.ok ? "" : " pb-badge--warn"}`}>
                    {c.ok ? "Good" : c.must ? "Fix this" : "Look at this"}
                  </span>{" "}
                  <strong>{c.what}</strong>
                  <p className="pb-muted" style={{ margin: 0 }}>
                    {c.detail}
                  </p>
                </li>
              ))}
            </ul>
          </div>
          {bad.length > 0 && (
            <p style={{ margin: 0 }}>Fix the file and upload it again before you send it.</p>
          )}
          <div className="pb-row">
            <button
              type="button"
              className="pb-button pb-button--accent"
              disabled={act.busy || bad.length > 0 || row?.campaignStatus === "pending_approval"}
              onClick={() =>
                void act.run(async () => {
                  await api(`${base}/${d.id}/deliver`, { body: {} });
                  await onSaved(f.client, d.id);
                  return "Sent for approval. We emailed the owner.";
                })
              }
            >
              {row?.campaignStatus === "pending_approval"
                ? "Waiting for their approval"
                : "Send for approval"}
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy}
              onClick={() =>
                void act.run(async () => {
                  const r = await api<{ sentTo: string }>(`${base}/${d.id}/test`, { body: {} });
                  return `A test copy is on its way to ${r.sentTo}.`;
                })
              }
            >
              Send me a test
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy}
              aria-expanded={Boolean(preview)}
              onClick={() =>
                preview
                  ? setPreview(null)
                  : void act.run(async () => setPreview(await api(`${base}/${d.id}/preview`)))
              }
            >
              {preview ? "Hide it" : "See it"}
            </button>
          </div>
          {preview && (
            <EmailPreview html={preview.html} subject={preview.subject} from={preview.from} />
          )}
        </>
      )}
    </section>
  );
}

function StudioNewsletters() {
  const { data, error, reload } = useApi<{
    clients: { slug: string; name: string }[];
    newsletters: Row[];
  }>("/api/studio/newsletters");
  const [open, setOpen] = useState<{ slug: string; id: string } | null>(null);
  const detail = useApi<Detail>(
    open ? `/api/studio/orgs/${open.slug}/newsletters/${open.id}` : null,
  );
  const top = useRef<HTMLDivElement>(null);
  const rows = data?.newsletters ?? [];
  const waiting = rows.filter((n) => yours(n) && (!n.uploadedAt || n.campaignStatus === "draft"));
  const d = open && detail.data?.id === open.id ? detail.data : null;
  const row = rows.find((n) => n.id === open?.id) ?? null;
  const show = (n: Row) => {
    setOpen({ slug: n.org.slug, id: n.id });
    top.current?.scrollIntoView();
  };
  return (
    <Shell>
      <PageHead title="Newsletters">
        Clients send their information. You design it, upload it and send it for their approval.
      </PageHead>
      {error && <Alert kind="error">{error.message}</Alert>}
      <div className="pb-stack">
        {waiting.length > 0 && (
          <section className="pb-card d-orange" aria-labelledby="in-h">
            <h2 id="in-h">Waiting on you</h2>
            <ul className="pb-list">
              {waiting.map((n) => (
                <li key={n.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                  <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                    <strong>
                      {n.org.name}: {n.issue}
                    </strong>
                    <p style={{ margin: 0 }}>
                      {n.campaignStatus === "draft"
                        ? `Asked for a change${n.reviewNote ? `: ${n.reviewNote}` : ""}`
                        : n.sentInAt && `Information came in ${formatDate(n.sentInAt)}`}
                    </p>
                  </div>
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    onClick={() => show(n)}
                  >
                    Open
                    <span className="pb-sr">
                      {" "}
                      {n.org.name}, {n.issue}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <div className="d-cols" ref={top}>
          <div className="d-wide pb-stack">
            {open && (
              <div className="pb-row" style={{ justifyContent: "space-between" }}>
                <h2 style={{ margin: 0 }}>
                  {row?.org.name}: {row?.issue}
                </h2>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => setOpen(null)}
                >
                  Start a different one
                </button>
              </div>
            )}
            {detail.error && open && <Alert kind="error">{detail.error.message}</Alert>}
            {d && open && (
              <Information d={d} base={`/api/studio/orgs/${open.slug}/newsletters/${d.id}`} />
            )}
            {data && (!open || d) && (
              <Work
                key={open?.id ?? "new"}
                slug={open?.slug ?? ""}
                clients={data.clients}
                row={row}
                d={d}
                onSaved={async (slug, id) => {
                  await Promise.all([reload(), open?.id === id ? detail.reload() : null]);
                  setOpen({ slug, id });
                }}
              />
            )}
          </div>
          <section className="pb-card d-teal d-narrow" aria-labelledby="sh-h">
            <h2 id="sh-h">How it works</h2>
            <ol className="d-how">
              <li>Design it anywhere, and export it as HTML or a ZIP with its pictures.</li>
              <li>
                Upload it here. We host the pictures and check links, names, size and the
                unsubscribe link.
              </li>
              <li>Send yourself a test, then send it for approval.</li>
              <li>The owner approves it and it goes to their list, or they ask for a change.</li>
            </ol>
          </section>
        </div>
        <h2>All newsletters</h2>
        {data && !rows.length && (
          <EmptyState title="No newsletters yet">
            They show here when a client sends information or you upload one.
          </EmptyState>
        )}
        {rows.length > 0 && (
          <table className="pb-table pb-table--stack">
            <thead>
              <tr>
                <th scope="col">Client</th>
                <th scope="col">Issue</th>
                <th scope="col">Where it stands</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((n) => (
                <tr key={n.id}>
                  <td data-label="Client">{n.org.name}</td>
                  <td data-label="Issue">
                    <button type="button" className="pb-textbutton" onClick={() => show(n)}>
                      {n.issue}
                      <span className="pb-sr"> for {n.org.name}</span>
                    </button>
                  </td>
                  <td data-label="Where it stands">{status(n)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <StudioNewsletters />
    </SessionGate>
  );
}
