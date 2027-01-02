"use client";

import { use, useRef, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  Select,
  useAction,
  useApi,
  PageHead,
} from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import type { Pipeline, Stage } from "@/lib/types";

interface Tag {
  id: string;
  name: string;
}
interface CustomField {
  id: string;
  entity: "contact" | "item";
  key: string;
  label: string;
  type: string;
  options: string[];
}
interface ImportResult {
  dryRun: boolean;
  created: number;
  skipped: number;
  problemRows: number;
  issues: { row: number; message: string }[];
}

function StageRow({ st, onSaved }: { st: Stage; onSaved: () => void }) {
  const ws = useWs();
  const [name, setName] = useState(st.name);
  const [portalLabel, setPortalLabel] = useState(st.portalLabel);
  const [notify, setNotify] = useState(st.notifyContact);
  const act = useAction();
  const dirty = name !== st.name || portalLabel !== st.portalLabel || notify !== st.notifyContact;
  return (
    <li>
      <form
        className="pb-stack"
        aria-label={`Stage: ${st.name}`}
        onSubmit={(e) => {
          e.preventDefault();
          void act.run(async () => {
            await api(`/api/orgs/${ws.slug}/stages/${st.id}`, {
              method: "PATCH",
              body: { name, portalLabel, notifyContact: notify },
            });
            onSaved();
          }, "Saved.");
        }}
      >
        <div className="pb-grid">
          <Field label="Your team sees" value={name} onChange={(e) => setName(e.target.value)} />
          <Field
            label="They see in the portal"
            value={portalLabel}
            onChange={(e) => setPortalLabel(e.target.value)}
          />
        </div>
        <Checkbox
          label="Email them when their request moves here"
          hint="The email says only the new status, never your notes."
          checked={notify}
          onChange={(e) => setNotify(e.target.checked)}
        />
        <Messages error={act.error} done={act.done} />
        {dirty && (
          <div>
            <button type="submit" className="pb-button pb-button--quiet" disabled={act.busy}>
              Save {name || "stage"}
            </button>
          </div>
        )}
      </form>
    </li>
  );
}

function Importer({ kind }: { kind: "contacts" | "items" }) {
  const ws = useWs();
  const input = useRef<HTMLInputElement>(null);
  const [text, setText] = useState<string | null>(null);
  const [fileName, setFileName] = useState("");
  const [result, setResult] = useState<ImportResult | null>(null);
  const act = useAction();
  const send = (dryRun: boolean) =>
    act.run(async () => {
      const res = await fetch(
        `/api/orgs/${ws.slug}/import/${kind}${dryRun ? "?dryRun=true" : ""}`,
        {
          method: "POST",
          headers: { "content-type": "text/csv" },
          body: text ?? "",
        },
      );
      const data = await res.json().catch(() => null);
      if (!res.ok)
        throw new ApiFailure(
          res.status,
          data?.error ?? "error",
          data?.message ?? "We couldn't read that file.",
        );
      setResult(data);
      if (!dryRun) {
        setText(null);
        if (input.current) input.current.value = "";
      }
    });
  const label = kind === "contacts" ? ws.labels.contacts : ws.labels.items;
  return (
    <div className="pb-stack">
      <div className="pb-field">
        <label htmlFor={`csv-${kind}`}>Choose a CSV file of {label.toLowerCase()}</label>
        <span className="pb-hint" id={`csv-${kind}-hint`}>
          {kind === "contacts"
            ? "Columns we use: first_name, last_name, email, phone, city, tags (separate with ;). Other columns are ignored."
            : "Columns we use: title, description, stage, contact_email, assigned_to (their email), due_on (YYYY-MM-DD)."}{" "}
          Rows with Social Security, bank or card numbers are refused.
        </span>
        <input
          id={`csv-${kind}`}
          ref={input}
          type="file"
          accept=".csv,text/csv"
          className="pb-input"
          aria-describedby={`csv-${kind}-hint`}
          onChange={async (e) => {
            const f = e.target.files?.[0];
            setResult(null);
            setFileName(f?.name ?? "");
            setText(f ? await f.text() : null);
          }}
        />
      </div>
      <div className="pb-row">
        <button
          type="button"
          className="pb-button pb-button--quiet"
          disabled={!text || act.busy}
          onClick={() => void send(true)}
        >
          Check the file first
        </button>
        <button
          type="button"
          className="pb-button"
          disabled={!text || !result?.dryRun || act.busy}
          onClick={() => void send(false)}
        >
          Import {fileName || "file"}
        </button>
      </div>
      <Messages error={act.error} done={null} />
      {result && (
        <div
          className={`pb-alert pb-alert--${result.problemRows ? "info" : "success"}`}
          role="status"
        >
          <p style={{ margin: 0 }}>
            {result.dryRun ? "If you import this file: " : "Imported: "}
            {result.created} new, {result.skipped} already here (skipped), {result.problemRows} with
            problems
            {result.problemRows ? " (these rows are left out)" : ""}.
          </p>
          {result.issues.length > 0 && (
            <ul style={{ margin: "8px 0 0" }}>
              {result.issues.slice(0, 20).map((x) => (
                <li key={`${x.row}-${x.message}`}>
                  Row {x.row}: {x.message}
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function Settings() {
  const ws = useWs();
  const pipelines = useApi<Pipeline[]>(`/api/orgs/${ws.slug}/pipelines`);
  const tags = useApi<Tag[]>(`/api/orgs/${ws.slug}/tags`);
  const fields = useApi<CustomField[]>(`/api/orgs/${ws.slug}/custom-fields`);
  const [tag, setTag] = useState("");
  const [cf, setCf] = useState({ entity: "contact", label: "", type: "text", options: "" });
  const act = useAction();
  if (!ws.manage) return <Alert kind="info">Your owner or manager looks after settings.</Alert>;
  const canExport = ws.role === "owner" || (!ws.role && ws.me.user.isStudioAdmin);

  return (
    <>
      <PageHead
        title={ws.info.org.type === "nonprofit" ? "Organization details" : "Business details"}
      >
        Your steps, your words and your records.
      </PageHead>
      <Messages error={act.error} done={act.done} />
      <div className="pb-stack" style={{ marginTop: 16 }}>
        {pipelines.data?.map((p) => (
          <section key={p.id} className="pb-card" aria-labelledby={`p-${p.id}`}>
            <h2 id={`p-${p.id}`}>{p.name}: stages</h2>
            <p className="pb-muted">
              Rename stages in your own words, and choose what people see in their portal.
            </p>
            <ol className="pb-list">
              {p.stages.map((st) => (
                <StageRow key={st.id} st={st} onSaved={() => void pipelines.reload()} />
              ))}
            </ol>
          </section>
        ))}
        <div className="pb-grid">
          <section className="pb-card" aria-labelledby="h-tags">
            <h2 id="h-tags">Tags</h2>
            <ul className="pb-list">
              {tags.data?.map((t) => (
                <li key={t.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                  {t.name}
                  <button
                    type="button"
                    className="pb-link-button"
                    onClick={() =>
                      confirm(`Delete the tag "${t.name}"? It comes off everyone who has it.`) &&
                      void act.run(async () => {
                        await api(`/api/orgs/${ws.slug}/tags/${t.id}`, { method: "DELETE" });
                        await tags.reload();
                      }, "Tag deleted.")
                    }
                  >
                    Delete<span className="pb-sr"> tag {t.name}</span>
                  </button>
                </li>
              ))}
            </ul>
            <form
              className="pb-row"
              style={{ alignItems: "end", marginTop: 12 }}
              onSubmit={(e) => {
                e.preventDefault();
                void act.run(async () => {
                  await api(`/api/orgs/${ws.slug}/tags`, { body: { name: tag } });
                  setTag("");
                  await tags.reload();
                }, "Tag added.");
              }}
            >
              <Field label="New tag" value={tag} onChange={(e) => setTag(e.target.value)} />
              <button type="submit" className="pb-button pb-button--quiet" disabled={!tag.trim()}>
                Add tag
              </button>
            </form>
          </section>
          <section className="pb-card" aria-labelledby="h-fields">
            <h2 id="h-fields">Your own fields</h2>
            <p className="pb-muted">
              Only add what you actually use. We won&apos;t store Social Security, bank or card
              numbers.
            </p>
            <ul className="pb-list">
              {fields.data?.map((f) => (
                <li key={f.id}>
                  {f.label}{" "}
                  <span className="pb-muted">
                    (
                    {f.entity === "contact"
                      ? ws.labels.contacts.toLowerCase()
                      : ws.labels.items.toLowerCase()}
                    , {f.type.replace("_", " ")})
                  </span>
                </li>
              ))}
            </ul>
            <form
              className="pb-stack"
              style={{ marginTop: 12 }}
              onSubmit={(e) => {
                e.preventDefault();
                void act.run(async () => {
                  await api(`/api/orgs/${ws.slug}/custom-fields`, {
                    body: {
                      entity: cf.entity,
                      label: cf.label,
                      type: cf.type,
                      options:
                        cf.type === "select"
                          ? cf.options
                              .split(",")
                              .map((o) => o.trim())
                              .filter(Boolean)
                          : [],
                    },
                  });
                  setCf({ ...cf, label: "", options: "" });
                  await fields.reload();
                }, "Field added.");
              }}
            >
              <Field
                label="Field name"
                value={cf.label}
                onChange={(e) => setCf({ ...cf, label: e.target.value })}
              />
              <Select
                label="For"
                value={cf.entity}
                onChange={(e) => setCf({ ...cf, entity: e.target.value })}
              >
                <option value="contact">{ws.labels.contacts}</option>
                <option value="item">{ws.labels.items}</option>
              </Select>
              <Select
                label="Kind of answer"
                value={cf.type}
                onChange={(e) => setCf({ ...cf, type: e.target.value })}
              >
                <option value="text">Short text</option>
                <option value="long_text">Long text</option>
                <option value="number">Number</option>
                <option value="date">Date</option>
                <option value="select">Pick from a list</option>
                <option value="checkbox">Yes or no</option>
              </Select>
              {cf.type === "select" && (
                <Field
                  label="Choices"
                  hint="Separate with commas"
                  value={cf.options}
                  onChange={(e) => setCf({ ...cf, options: e.target.value })}
                />
              )}
              <div>
                <button
                  type="submit"
                  className="pb-button pb-button--quiet"
                  disabled={!cf.label.trim()}
                >
                  Add field
                </button>
              </div>
            </form>
          </section>
        </div>
        <section className="pb-card" aria-labelledby="h-import">
          <h2 id="h-import">Bring in your records</h2>
          <p className="pb-muted">
            Check a file first to see what would happen. People already here (same email) are
            skipped, never overwritten.
          </p>
          <div className="pb-grid">
            <div>
              <h3>{ws.labels.contacts}</h3>
              <Importer kind="contacts" />
            </div>
            <div>
              <h3>{ws.labels.items}</h3>
              <Importer kind="items" />
            </div>
          </div>
        </section>
        <section className="pb-card d-black" aria-labelledby="h-export">
          <h2 id="h-export">Download everything</h2>
          <p>
            A zip of all your records and files, as spreadsheets and as JSON, for your own backup or
            to hand over. Your data is yours.
          </p>
          {canExport ? (
            <a className="pb-button" href={`/api/orgs/${ws.slug}/export`} download>
              Download all our data
            </a>
          ) : (
            <p className="pb-muted" style={{ margin: 0 }}>
              Only the owner can download everything. Downloads are logged.
            </p>
          )}
        </section>
      </div>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Settings />
    </WorkspacePage>
  );
}
