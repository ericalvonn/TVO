"use client";

import { use, useState } from "react";
import { NotConnected, PortalError, PortalPage, call, usePortal, when } from "@/lib/portal";

interface Msg {
  id: string;
  fromMe: boolean;
  channel: "email" | "portal";
  subject: string | null;
  body: string;
  author: string | null;
  createdAt: string;
}

interface Prefs {
  available: boolean;
  email: string | null;
  marketing: boolean;
  wording: string | null;
}

function EmailPreferences({ slug, orgName }: { slug: string; orgName: string }) {
  const { data, error, reload } = usePortal<Prefs>(slug, `/api/portal/${slug}/email-preferences`);
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  if (error || !data || !data.available) return null;
  const change = async (marketing: boolean) => {
    setBusy(true);
    setNote(null);
    try {
      await fetch(`/api/portal/${slug}/email-preferences`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ marketing }),
        credentials: "same-origin",
      }).then((r) => {
        if (!r.ok) throw new Error();
      });
      await reload();
      setNote(marketing ? "You're on the email list." : "You won't get news or offers by email.");
    } catch {
      setNote("That didn't work. Please try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <section aria-labelledby="h-prefs" className="pb-card pb-stack" style={{ marginTop: 24 }}>
      <h2 id="h-prefs" style={{ margin: 0 }}>
        Email from {orgName}
      </h2>
      <p style={{ margin: 0 }}>
        {data.marketing
          ? `You get news and offers${data.email ? ` at ${data.email}` : ""}.`
          : "You don't get news or offers by email."}{" "}
        Messages about things you booked or asked for still come either way.
      </p>
      {!data.marketing && data.wording && (
        <p className="pb-muted" style={{ margin: 0 }}>
          By joining you agree: &ldquo;{data.wording}&rdquo;
        </p>
      )}
      {note && (
        <p role="status" style={{ margin: 0 }}>
          {note}
        </p>
      )}
      <div>
        <button
          type="button"
          className={`pb-button ${data.marketing ? "pb-button--quiet" : "pb-button--accent"}`}
          disabled={busy || (!data.marketing && !data.email)}
          onClick={() => void change(!data.marketing)}
        >
          {data.marketing ? "Stop news and offers" : "Send me news and offers"}
        </button>
      </div>
    </section>
  );
}

function Thread({ slug, orgName }: { slug: string; orgName: string }) {
  const { data, error, reload } = usePortal<{ messages: Msg[] }>(
    slug,
    `/api/portal/${slug}/messages`,
  );
  const [body, setBody] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  if (error)
    return error.status === 404 ? (
      <NotConnected name={orgName} />
    ) : (
      <div className="pb-alert pb-alert--info" role="status">
        {error.status === 403 ? `Messaging isn't available with ${orgName}.` : error.message}
      </div>
    );
  if (!data) return <p role="status">Loading…</p>;
  return (
    <>
      {data.messages.length === 0 ? (
        <p className="pb-muted">No messages yet. Write below and the team will see it.</p>
      ) : (
        <ol className="pb-list" aria-label="Messages" style={{ listStyle: "none", padding: 0 }}>
          {data.messages.map((m) => (
            <li
              key={m.id}
              className="pb-card"
              style={{
                marginLeft: m.fromMe ? "auto" : 0,
                marginRight: m.fromMe ? 0 : "auto",
                maxWidth: "88%",
                background: m.fromMe ? "var(--pb-paper)" : undefined,
              }}
            >
              <p className="pb-muted" style={{ margin: 0, fontSize: "0.875rem" }}>
                {m.fromMe ? "You" : (m.author ?? orgName)} · {when(m.createdAt)}
                {m.channel === "email" ? " · by email" : ""}
              </p>
              {m.subject && <p style={{ margin: "4px 0 0", fontWeight: 700 }}>{m.subject}</p>}
              <p style={{ margin: "4px 0 0", whiteSpace: "pre-wrap" }}>{m.body}</p>
            </li>
          ))}
        </ol>
      )}
      <form
        className="pb-stack"
        style={{ marginTop: 16 }}
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setErr(null);
          call(`/api/portal/${slug}/messages`, { body })
            .then(
              async () => {
                setBody("");
                await reload();
              },
              (x) =>
                setErr(
                  x instanceof PortalError ? x.message : "That didn't send. Please try again.",
                ),
            )
            .finally(() => setBusy(false));
        }}
      >
        <div className="pb-field">
          <label htmlFor="msg">Your message</label>
          <textarea
            id="msg"
            className="pb-textarea"
            rows={4}
            maxLength={5000}
            required
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
        </div>
        {err && (
          <div className="pb-alert pb-alert--error" role="alert">
            {err}
          </div>
        )}
        <div>
          <button
            type="submit"
            className="pb-button pb-button--accent"
            disabled={busy || !body.trim()}
          >
            Send message
          </button>
        </div>
      </form>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  return (
    <PortalPage slug={slug}>
      {(org) => (
        <>
          <h1>Messages with {org.name}</h1>
          <Thread slug={slug} orgName={org.name} />
          <EmailPreferences slug={slug} orgName={org.name} />
        </>
      )}
    </PortalPage>
  );
}
