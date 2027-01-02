"use client";

import Link from "next/link";
import { use, useRef, useState } from "react";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  PageHead,
  TextArea,
  formatDate,
  useAction,
  useApi,
} from "@/components/ui";
import { PageEditor } from "@/components/Website";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { api } from "@/lib/api";
import { inWords, photoAddress, type Site, type SiteChange, type Value } from "@/lib/website";

/** What was there and what's there now. */
function Edits({ c, site }: { c: SiteChange; site: Site }) {
  return (
    <dl className="pb-stack" style={{ margin: 0 }}>
      {c.edits.map((e, i) => {
        const pics = e.kind === "photo" ? [e.to] : (e.to.photos ?? []);
        return (
          <div key={i}>
            <dt>
              <strong>{e.label}</strong>
            </dt>
            <dd style={{ margin: 0, whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
              {inWords(e.kind, e.to)}
              {inWords(e.kind, e.from) !== inWords(e.kind, e.to) && (
                <span style={{ display: "block", opacity: 0.85 }}>
                  Was: {inWords(e.kind, e.from) || "nothing"}
                </span>
              )}
              {c.status === "waiting" && (
                <span className="pb-row">
                  {pics.map((p, j) => {
                    const src = photoAddress({ alt: "", ...p }, site.photos, site.url);
                    return src && !p.hide ? (
                      <img key={j} className="d-thumb" src={src} alt={p.alt ?? ""} />
                    ) : null;
                  })}
                </span>
              )}
            </dd>
          </div>
        );
      })}
    </dl>
  );
}

function Waiting({ c, site, reload }: { c: SiteChange; site: Site; reload: () => Promise<void> }) {
  const ws = useWs();
  const act = useAction();
  const [no, setNo] = useState(false);
  const [note, setNote] = useState("");
  const decide = (ok: boolean) =>
    void act.run(async () => {
      await api(`/api/ws/${ws.slug}/website/changes/${c.id}/decide`, { body: { ok, note } });
      await reload();
    });
  return (
    <li>
      <p style={{ margin: "0 0 8px" }}>
        <strong>{c.what}</strong> · {c.by || "Someone on your team"}, {formatDate(c.at)}
      </p>
      <Edits c={c} site={site} />
      <Messages error={act.error} done={null} />
      {site.canPublish &&
        (no ? (
          <div className="pb-stack" style={{ marginTop: 12 }}>
            <TextArea
              label="Why not? (optional)"
              rows={2}
              maxLength={1000}
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div className="pb-row">
              <button
                type="button"
                className="pb-button"
                disabled={act.busy}
                onClick={() => decide(false)}
              >
                Don&apos;t publish it
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                onClick={() => setNo(false)}
              >
                Go back
              </button>
            </div>
          </div>
        ) : (
          <div className="pb-row" style={{ marginTop: 12 }}>
            <button
              type="button"
              className="pb-button"
              disabled={act.busy}
              onClick={() => decide(true)}
            >
              Publish it
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => setNo(true)}
            >
              Not this one
            </button>
          </div>
        ))}
    </li>
  );
}

function NoticeForm({ site, done }: { site: Site; done: (published: boolean) => Promise<void> }) {
  const ws = useWs();
  const act = useAction();
  const was = site.notice ?? {};
  const [n, setN] = useState({
    text: was.text ?? "",
    link: was.link ?? "",
    linkText: was.linkText ?? "",
    until: was.until ?? "",
  });
  const set = (k: keyof typeof n) => (e: { target: { value: string } }) =>
    setN({ ...n, [k]: e.target.value });
  const send = (notice: Value) =>
    void act.run(async () => {
      const r = await api<{ published: boolean }>(`/api/ws/${ws.slug}/website/changes`, {
        body: { notice },
      });
      await done(r.published);
    });
  return (
    <form
      className="pb-card pb-stack"
      aria-labelledby="notice-h"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        if (!n.text.trim()) return act.setError("Write the message.");
        send(n);
      }}
    >
      <h2 id="notice-h" style={{ margin: 0 }}>
        A message across the top
      </h2>
      <p className="pb-muted" style={{ margin: 0 }}>
        For holiday hours, a sale or a closing. It shows on every page.
      </p>
      <Field
        label="Message"
        placeholder="We're closed Monday, January 18."
        maxLength={300}
        value={n.text}
        onChange={set("text")}
      />
      <div className="pb-grid">
        <Field
          label="Link (optional)"
          placeholder="https:// or /contact"
          maxLength={500}
          value={n.link}
          onChange={set("link")}
        />
        <Field
          label="Link words"
          placeholder="Learn more"
          maxLength={80}
          value={n.linkText}
          onChange={set("linkText")}
        />
        <Field
          label="Take it down after (optional)"
          type="date"
          value={n.until}
          onChange={set("until")}
        />
      </div>
      <Messages error={act.error} done={act.done} />
      <div className="pb-row">
        <button type="submit" className="pb-button" disabled={act.busy}>
          {site.canPublish ? "Put it up" : "Send for an OK"}
        </button>
        {was.text && (
          <button
            type="button"
            className="pb-button pb-button--quiet"
            disabled={act.busy}
            onClick={() => send({})}
          >
            Take it down
          </button>
        )}
      </div>
    </form>
  );
}

function SiteHome({ site, reload }: { site: Site; reload: () => Promise<void> }) {
  const ws = useWs();
  const act = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const top = useRef<HTMLDivElement>(null);
  const done = async (published: boolean) => {
    await reload();
    setOpen(null);
    setSaid(
      published
        ? "Published. It shows on your website within a minute."
        : "Sent. An owner or manager will look at it.",
    );
    top.current?.scrollIntoView();
  };
  const last = site.recent.find((c) => c.status === "published");
  const host = site.url.replace(/^https?:\/\//, "");
  return (
    <div className="pb-stack" ref={top}>
      <PageHead title="Website">Change the words and photos on your website.</PageHead>
      {said && <Alert kind="success">{said}</Alert>}
      <section
        className="pb-card d-teal pb-row"
        aria-label="Your website"
        style={{ justifyContent: "space-between" }}
      >
        <div style={{ flex: "1 1 260px", minWidth: 0 }}>
          <h2 style={{ margin: 0, overflowWrap: "anywhere" }}>{host}</h2>
          <p style={{ margin: "4px 0 0" }}>
            {last
              ? `Last changed ${formatDate(last.at)}${last.by ? ` by ${last.by}` : ""}`
              : "Nothing changed from here yet"}
          </p>
        </div>
        <a className="pb-button pb-button--quiet" href={site.url} target="_blank" rel="noreferrer">
          Open your website
        </a>
      </section>
      {site.waiting.length > 0 && (
        <section className="pb-card d-orange" aria-labelledby="wait-h">
          <h2 id="wait-h">{site.canPublish ? "Waiting for your OK" : "Waiting for an OK"}</h2>
          <ul className="pb-list">
            {site.waiting.map((c) => (
              <Waiting key={c.id} c={c} site={site} reload={reload} />
            ))}
          </ul>
        </section>
      )}
      <div className="d-cols">
        <div className="d-wide pb-stack">
          {open ? (
            <PageEditor
              key={open}
              id={open}
              canPublish={site.canPublish}
              onDone={done}
              onClose={() => setOpen(null)}
            />
          ) : (
            <section className="pb-card" aria-labelledby="pages-h">
              <h2 id="pages-h">Change a page</h2>
              <ul className="pb-list">
                {site.pages.map((p) => (
                  <li key={p.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <strong>{p.title}</strong>
                      <span className="pb-muted">
                        {" "}
                        · {p.spots} {p.spots === 1 ? "thing" : "things"} you can change
                      </span>
                    </span>
                    <button
                      type="button"
                      className="pb-button"
                      disabled={!site.canChange}
                      onClick={() => {
                        setSaid(null);
                        setOpen(p.id);
                      }}
                    >
                      Change<span className="pb-sr"> the {p.title} page</span>
                    </button>
                  </li>
                ))}
              </ul>
              {!site.pages.length && (
                <p style={{ margin: 0 }}>We&apos;re still choosing what you can change.</p>
              )}
              {!site.canChange && (
                <p className="pb-muted" style={{ margin: 0 }}>
                  Only owners and managers change this website.
                </p>
              )}
            </section>
          )}
          {site.canChange && (
            <NoticeForm key={JSON.stringify(site.notice)} site={site} done={done} />
          )}
        </div>
        <div className="d-narrow pb-stack">
          {site.canPublish && (
            <section className="pb-card pb-stack" aria-labelledby="who-h">
              <h2 id="who-h" style={{ margin: 0 }}>
                Who can change it
              </h2>
              <p style={{ margin: 0 }}>Owners and managers publish right away.</p>
              <Checkbox
                label="Staff can send changes for an OK"
                checked={site.staffCanSuggest}
                disabled={act.busy}
                onChange={(e) =>
                  void act.run(async () => {
                    await api(`/api/ws/${ws.slug}/website/staff`, {
                      method: "PUT",
                      body: { on: e.target.checked },
                    });
                    await reload();
                  })
                }
              />
            </section>
          )}
          <section className="pb-card" aria-labelledby="recent-h">
            <h2 id="recent-h">Recent changes</h2>
            <Messages error={act.error} done={null} />
            {!site.recent.length && <p style={{ margin: 0 }}>None yet.</p>}
            <ul className="pb-list">
              {site.recent.map((c) => (
                <li key={c.id}>
                  <strong>
                    {c.undo ? "Put back: " : ""}
                    {c.what}
                  </strong>
                  <p className="pb-muted" style={{ margin: 0 }}>
                    {c.status === "declined" ? "Not published · " : ""}
                    {c.by ? `${c.by}, ` : ""}
                    {formatDate(c.at)}
                    {c.note && ` · “${c.note}”`}
                  </p>
                  <details>
                    <summary>See what changed</summary>
                    <Edits c={c} site={site} />
                  </details>
                  {site.canPublish && c.status === "published" && (
                    <button
                      type="button"
                      className="pb-textbutton"
                      disabled={act.busy}
                      onClick={() =>
                        void act.run(async () => {
                          await api(`/api/ws/${ws.slug}/website/changes/${c.id}/undo`, {
                            body: {},
                          });
                          await reload();
                          setSaid("Put back the way it was.");
                          top.current?.scrollIntoView();
                        })
                      }
                    >
                      Undo<span className="pb-sr"> {c.what}</span>
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </section>
          {ws.manage && (
            <section className="pb-card d-black pb-stack" aria-labelledby="big-h">
              <h2 id="big-h" style={{ margin: 0 }}>
                Something bigger?
              </h2>
              <p style={{ margin: 0 }}>
                A new page, a new look, or something that isn&apos;t here.
              </p>
              <div>
                <Link className="pb-button" href={`${ws.base}/studio-work`}>
                  Ask the studio
                </Link>
              </div>
            </section>
          )}
        </div>
      </div>
    </div>
  );
}

function WebsitePage() {
  const ws = useWs();
  const { data, error, reload } = useApi<Site | { on: false }>(`/api/ws/${ws.slug}/website`);
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!data) return <p role="status">Loading…</p>;
  if (data.on) return <SiteHome site={data} reload={reload} />;
  return (
    <div className="pb-stack">
      <PageHead title="Website">Change the words and photos on your website from here.</PageHead>
      <section className="pb-card pb-stack" aria-labelledby="off-h">
        <h2 id="off-h" style={{ margin: 0 }}>
          Your website isn&apos;t connected yet
        </h2>
        <p style={{ margin: 0 }}>
          Once we connect it, you and your team can change words, buttons and photos yourselves, put
          a message across the top, and undo any change.
        </p>
        {ws.manage && (
          <div>
            <Link className="pb-button" href={`${ws.base}/studio-work`}>
              Ask the studio to connect it
            </Link>
          </div>
        )}
      </section>
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <WebsitePage />
    </WorkspacePage>
  );
}
