"use client";

import Link from "next/link";
import { use, useState } from "react";
import { FilePick } from "@/components/FilePick";
import { Shell } from "@/components/Shell";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  PageHead,
  Select,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { SessionGate } from "@/lib/session";
import { upload } from "@/lib/upload";
import { inWords, type Kind, type Value } from "@/lib/website";

type SpotKind = Exclude<Kind, "notice">;
interface Setup {
  name: string;
  url: string | null;
  on: boolean;
  snippet: string;
  pages: { id: string; title: string; path: string; spots: number }[];
}
interface Found {
  spot: number;
  kind: SpotKind;
  tag: string;
  value: Value;
  key: string | null;
  mixed: boolean;
  inside: number | null;
}
interface Page {
  id: string;
  path: string;
  title: string;
  uploaded: boolean;
  found: Found[];
  fields: {
    id: string;
    key: string;
    kind: SpotKind;
    label: string;
    spot: number | null;
    changed: boolean;
  }[];
}
interface Row {
  id?: string;
  key?: string;
  spot: number | null;
  kind: SpotKind;
  label: string;
}

const KIND: Record<SpotKind, string> = {
  words: "Words",
  button: "Button",
  photo: "Photo",
  gallery: "Photo group",
};
const suggest = (f: Found) => {
  const t = inWords(f.kind, f.value).replace(/\s+/g, " ");
  if (f.kind === "photo") return f.value.alt ? f.value.alt.slice(0, 60) : "Photo";
  if (f.kind === "gallery") return "Photos";
  if (f.kind === "button") return `${(f.value.text ?? "").slice(0, 40)} button`;
  return /^h1$/.test(f.tag) ? "Main headline" : t.slice(0, 40);
};

function Spots({ base, page, onSaved }: { base: string; page: Page; onSaved: (p: Page) => void }) {
  const [rows, setRows] = useState<Row[]>(page.fields);
  const [hand, setHand] = useState<{ kind: SpotKind; label: string }>({ kind: "words", label: "" });
  const act = useAction();
  const at = (spot: number) => rows.find((r) => r.spot === spot);
  const put = (spot: number | null, label: string, key?: string) =>
    setRows(rows.map((r) => (r.spot === spot && r.key === key ? { ...r, label } : r)));
  const byHand = rows.filter((r) => r.spot === null);
  const gone = page.fields.filter((f) => f.changed && !rows.some((r) => r.id === f.id));
  return (
    <div className="pb-stack">
      {page.uploaded && (
        <div>
          <h3>Pick what they can change</h3>
          <ul className="pb-list">
            {page.found.map((f) => {
              const r = at(f.spot);
              return (
                <li key={f.spot}>
                  <Checkbox
                    label={
                      <>
                        <span className="pb-badge">{KIND[f.kind]}</span>{" "}
                        <span style={{ overflowWrap: "anywhere" }}>
                          {inWords(f.kind, f.value).slice(0, 160)}
                          {f.kind === "photo" && ` (${f.value.src})`}
                        </span>
                      </>
                    }
                    hint={
                      f.mixed
                        ? "Has a link or styling inside. New words would replace it."
                        : undefined
                    }
                    checked={Boolean(r)}
                    onChange={(e) =>
                      setRows(
                        e.target.checked
                          ? [...rows, { spot: f.spot, kind: f.kind, label: suggest(f) }].sort(
                              (a, b) => (a.spot ?? 1e9) - (b.spot ?? 1e9),
                            )
                          : rows.filter((x) => x.spot !== f.spot),
                      )
                    }
                  />
                  {r && (
                    <Field
                      label="What they'll see it called"
                      maxLength={120}
                      value={r.label}
                      onChange={(e) => put(f.spot, e.target.value, r.key)}
                    />
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="pb-stack">
        <h3 style={{ margin: 0 }}>Spots you mark yourself</h3>
        <p className="pb-muted" style={{ margin: 0 }}>
          For WordPress and other builders. Save first, then give that block the class shown here.
        </p>
        <ul className="pb-list">
          {byHand.map((r) => (
            <li
              key={r.key ?? r.label}
              className="pb-row"
              style={{ justifyContent: "space-between" }}
            >
              <span>
                <span className="pb-badge">{KIND[r.kind]}</span> {r.label}
                {r.key && (
                  <>
                    {" "}
                    <code>pb-edit-{r.key}</code>
                  </>
                )}
              </span>
              <button
                type="button"
                className="pb-textbutton"
                onClick={() => setRows(rows.filter((x) => x !== r))}
              >
                Remove<span className="pb-sr"> {r.label}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="pb-row" style={{ alignItems: "flex-end" }}>
          <Field
            label="Name"
            placeholder="Main headline"
            maxLength={120}
            value={hand.label}
            onChange={(e) => setHand({ ...hand, label: e.target.value })}
          />
          <Select
            label="Kind"
            value={hand.kind}
            onChange={(e) => setHand({ ...hand, kind: e.target.value as SpotKind })}
          >
            {Object.entries(KIND).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            disabled={!hand.label.trim()}
            onClick={() => {
              setRows([...rows, { ...hand, spot: null }]);
              setHand({ ...hand, label: "" });
            }}
          >
            Add it
          </button>
        </div>
      </div>
      {gone.length > 0 && (
        <Alert kind="info">
          {gone.map((g) => g.label).join(", ")}: they changed this. Saving takes it off the list and
          the website goes back to its own words.
        </Alert>
      )}
      <Messages error={act.error} done={act.done} />
      <div className="pb-row">
        <button
          type="button"
          className="pb-button pb-button--accent"
          disabled={act.busy}
          onClick={() =>
            void act.run(async () => {
              const p = await api<Page>(`${base}/pages/${page.id}/spots`, {
                method: "PUT",
                body: {
                  spots: rows.map(({ id, spot, kind, label }) => ({ id, spot, kind, label })),
                },
              });
              setRows(p.fields);
              onSaved(p);
              return page.uploaded
                ? "Saved. Download the page and put it on the website in place of the old one."
                : "Saved. Add the classes shown to those blocks.";
            })
          }
        >
          Save these spots
        </button>
        {page.uploaded && page.fields.some((f) => f.spot !== null) && (
          <a className="pb-button pb-button--quiet" href={`${base}/pages/${page.id}/file`} download>
            Download the page
          </a>
        )}
      </div>
    </div>
  );
}

function Website({ slug }: { slug: string }) {
  const base = `/api/studio/orgs/${slug}/website`;
  const { data: d, error, reload } = useApi<Setup>(base);
  const [url, setUrl] = useState<string | null>(null);
  const [f, setF] = useState({ path: "/", title: "Home" });
  const [page, setPage] = useState<Page | null>(null);
  const act = useAction();
  const add = useAction();
  const save = (on: boolean, msg: string) =>
    void act.run(async () => {
      await api(base, { method: "PUT", body: { url: url ?? d?.url ?? "", on } });
      await reload();
      setUrl(null);
      return msg;
    });
  const send = (file: Blob) =>
    void add.run(async () => {
      const p = await upload<Page>(`${base}/pages?${new URLSearchParams(f)}`, file);
      setPage(p);
      await reload();
    });
  return (
    <Shell>
      <p>
        <Link href={`/studio/orgs/${slug}`}>← {d?.name ?? "Client"}</Link>
      </p>
      <PageHead title="Their website">
        Choose which words and photos they can change from their dashboard.
      </PageHead>
      {error && <Alert kind="error">{error.message}</Alert>}
      {d && (
        <div className="d-cols">
          <div className="d-wide pb-stack">
            <section className="pb-card pb-stack" aria-labelledby="site-h">
              <h2 id="site-h" style={{ margin: 0 }}>
                1. The website
              </h2>
              <Field
                label="Address"
                placeholder="https://www.example.org"
                value={url ?? d.url ?? ""}
                onChange={(e) => setUrl(e.target.value)}
              />
              <Messages error={act.error} done={act.done} />
              <div className="pb-row">
                <button
                  type="button"
                  className="pb-button"
                  disabled={act.busy}
                  onClick={() => save(d.on, "Saved.")}
                >
                  Save the address
                </button>
                {d.url && (
                  <button
                    type="button"
                    className={`pb-button ${d.on ? "pb-button--quiet" : "pb-button--accent"}`}
                    disabled={act.busy}
                    onClick={() =>
                      (!d.on ||
                        window.confirm(
                          "Turn this off? The website goes back to its own words, and they can't change it from here.",
                        )) &&
                      save(
                        !d.on,
                        d.on ? "It's off." : "It's on. They'll see Website in their menu.",
                      )
                    }
                  >
                    {d.on ? "Turn it off" : "Turn it on for them"}
                  </button>
                )}
              </div>
            </section>
            {d.url && (
              <section className="pb-card pb-stack" aria-labelledby="pages-h">
                <h2 id="pages-h" style={{ margin: 0 }}>
                  2. Pages and spots
                </h2>
                {d.pages.length > 0 && (
                  <ul className="pb-list">
                    {d.pages.map((p) => (
                      <li key={p.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                        <span>
                          <strong>{p.title}</strong>{" "}
                          <span className="pb-muted">
                            {p.path} · {p.spots} {p.spots === 1 ? "spot" : "spots"}
                          </span>
                        </span>
                        <span className="pb-row">
                          <button
                            type="button"
                            className="pb-button pb-button--quiet"
                            onClick={() =>
                              void add.run(async () =>
                                setPage(await api<Page>(`${base}/pages/${p.id}`)),
                              )
                            }
                          >
                            Open<span className="pb-sr"> {p.title}</span>
                          </button>
                          <button
                            type="button"
                            className="pb-textbutton"
                            onClick={() =>
                              window.confirm(
                                `Remove ${p.title}? Its words go back to what's on the website. This can't be undone.`,
                              ) &&
                              void add.run(async () => {
                                await api(`${base}/pages/${p.id}`, { method: "DELETE" });
                                setPage(null);
                                await reload();
                              })
                            }
                          >
                            Remove<span className="pb-sr"> {p.title}</span>
                          </button>
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
                <div className="pb-grid">
                  <Field
                    label="Page address"
                    hint="/ is the home page"
                    value={f.path}
                    onChange={(e) => setF({ ...f, path: e.target.value })}
                  />
                  <Field
                    label="Page name"
                    hint="What they'll see"
                    value={f.title}
                    onChange={(e) => setF({ ...f, title: e.target.value })}
                  />
                </div>
                <FilePick
                  label="Upload the page"
                  hint="Its HTML file. We find the words and photos in it."
                  accept=".html,.htm"
                  busy={add.busy}
                  onFiles={(x) => send(x[0]!)}
                />
                <div>
                  <button
                    type="button"
                    className="pb-textbutton"
                    disabled={add.busy}
                    onClick={() =>
                      void add.run(async () => {
                        setPage(
                          await api<Page>(`${base}/pages?${new URLSearchParams(f)}`, { body: {} }),
                        );
                        await reload();
                      })
                    }
                  >
                    No file? Add the page and mark it yourself
                  </button>
                </div>
                <Messages error={add.error} done={add.done} />
              </section>
            )}
            {page && (
              <section className="pb-card pb-stack" aria-labelledby="page-h">
                <h2 id="page-h" style={{ margin: 0 }}>
                  {page.title} <span className="pb-muted">{page.path}</span>
                </h2>
                <Spots
                  key={`${page.id}:${page.found.length}`}
                  base={base}
                  page={page}
                  onSaved={(p) => {
                    setPage(p);
                    void reload();
                  }}
                />
              </section>
            )}
          </div>
          <div className="d-narrow pb-stack">
            <section className="pb-card d-teal" aria-labelledby="how-h">
              <h2 id="how-h">How it works</h2>
              <ol className="d-how">
                <li>Upload a page&apos;s HTML file and tick what they can change.</li>
                <li>Download the page. It&apos;s marked, and the script is already in it.</li>
                <li>Put it on the website in place of the old one.</li>
                <li>Turn it on. What they publish shows within a minute.</li>
              </ol>
            </section>
            <section className="pb-card pb-stack" aria-labelledby="code-h">
              <h2 id="code-h" style={{ margin: 0 }}>
                The script
              </h2>
              <p style={{ margin: 0 }}>
                Already in pages you download. For WordPress and other builders, add it once to
                every page&apos;s header.
              </p>
              <pre className="d-code" tabIndex={0} aria-label="Script to copy">
                {d.snippet}
              </pre>
            </section>
          </div>
        </div>
      )}
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <SessionGate>
      <Website slug={slug} />
    </SessionGate>
  );
}
