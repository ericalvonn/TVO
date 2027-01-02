"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/api";
import { issueStatus, type ClientNewsletter } from "@/lib/newsletters";
import { Field, Messages, formatDay, useAction, useApi } from "./ui";
import { useWs } from "./Workspace";

/** Their custom newsletter: what's waiting, a new one, and how it works. */
export function Newsletters() {
  const ws = useWs();
  const router = useRouter();
  const act = useAction();
  const { data } = useApi<{ newsletters: ClientNewsletter[] }>(`/api/ws/${ws.slug}/newsletters`);
  const [issue, setIssue] = useState("");
  const all = data?.newsletters ?? [];
  const ready = all.filter((n) => n.campaignStatus === "pending_approval");
  const href = (n: ClientNewsletter) =>
    n.campaignId ? `${ws.base}/campaigns/${n.campaignId}` : `${ws.base}/newsletters/${n.id}`;
  return (
    <>
      {ready.map((n) => (
        <section
          key={n.id}
          className="pb-card d-orange pb-row"
          aria-label={`${n.issue} newsletter`}
          style={{ justifyContent: "space-between" }}
        >
          <div style={{ flex: "1 1 260px" }}>
            <h2 style={{ margin: 0 }}>Your {n.issue} newsletter is ready</h2>
            <p style={{ margin: "4px 0 0" }}>
              Read it, then approve it or ask for a change. Nothing goes out until an owner approves
              it.
            </p>
          </div>
          <Link className="pb-button" href={href(n)}>
            Read the newsletter
          </Link>
        </section>
      ))}
      <div className="d-cols">
        <section className="pb-card pb-stack d-wide" aria-labelledby="news-h">
          <h2 id="news-h" style={{ margin: 0 }}>
            Your custom newsletter
          </h2>
          <p style={{ margin: 0 }}>
            Send us your words, photos and numbers. We design it in your branding and bring it back
            here for your approval.
          </p>
          <form
            className="pb-row"
            style={{ alignItems: "flex-end" }}
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              if (!issue.trim()) return act.setError("Name this issue, like February.");
              void act.run(async () => {
                const r = await api<{ id: string }>(`/api/ws/${ws.slug}/newsletters`, {
                  body: { issue },
                });
                router.push(`${ws.base}/newsletters/${r.id}`);
              });
            }}
          >
            <div style={{ flex: "1 1 220px" }}>
              <Field
                label="Which issue is it?"
                placeholder="February"
                maxLength={120}
                value={issue}
                onChange={(e) => setIssue(e.target.value)}
              />
            </div>
            <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
              Start a newsletter
            </button>
          </form>
          <Messages error={act.error} done={act.done} />
          {all.length > 0 && (
            <ul className="pb-list" aria-label="Your newsletters">
              {all.map((n) => {
                const s = issueStatus(n);
                return (
                  <li key={n.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                    <span>
                      <Link href={href(n)}>
                        <strong>{n.issue}</strong>
                      </Link>
                      <span className="pb-muted"> · {formatDay(n.updatedAt)}</span>
                    </span>
                    <span className={`pb-badge${s.warn ? " pb-badge--warn" : ""}`}>{s.text}</span>
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section className="pb-card d-teal d-narrow" aria-labelledby="how-h">
          <h2 id="how-h">How it works</h2>
          <ol className="d-how">
            <li>Tell us what it should say, and add your photos.</li>
            <li>We design it in your branding.</li>
            <li>You read it here and approve it, or ask for a change.</li>
            <li>It goes to everyone on your list who said yes to your news.</li>
          </ol>
        </section>
      </div>
    </>
  );
}
