"use client";

import Link from "next/link";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  TextArea,
  formatDate,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";

interface Settings {
  fromName: string;
  replyTo: string | null;
  mailingAddress: string;
  ready: boolean;
  inboundReplies: boolean;
}

interface Suppression {
  id: string;
  email: string;
  reason: "bounce" | "complaint";
  detail: string | null;
  createdAt: string;
}

function SettingsForm({ initial }: { initial: Settings }) {
  const ws = useWs();
  const [fromName, setFromName] = useState(initial.fromName);
  const [replyTo, setReplyTo] = useState(initial.replyTo ?? "");
  const [mailingAddress, setMailingAddress] = useState(initial.mailingAddress);
  const act = useAction();
  return (
    <form
      className="pb-card pb-stack"
      aria-label="Sender details"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(`/api/ws/${ws.slug}/email/settings`, {
            method: "PUT",
            body: { fromName, replyTo, mailingAddress },
          });
          return "Saved. New emails will use these details.";
        });
      }}
    >
      <h2 style={{ margin: 0 }}>Sender details</h2>
      <Field
        label="Name people see in their inbox"
        required
        maxLength={80}
        value={fromName}
        onChange={(e) => setFromName(e.target.value)}
      />
      <Field
        label="Where campaign replies go (optional)"
        type="email"
        maxLength={254}
        hint={
          initial.inboundReplies
            ? "Replies to one-to-one messages come back into the inbox here. Campaign replies go to this address."
            : "Replies go to this address."
        }
        value={replyTo}
        onChange={(e) => setReplyTo(e.target.value)}
      />
      <TextArea
        label="Mailing address (required by law in every marketing email)"
        required
        maxLength={300}
        rows={3}
        value={mailingAddress}
        onChange={(e) => setMailingAddress(e.target.value)}
        hint="A street address or a registered PO box."
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Save sender details
        </button>
      </div>
    </form>
  );
}

function EmailSettings() {
  const ws = useWs();
  const settings = useApi<Settings>(`/api/ws/${ws.slug}/email/settings`);
  const sup = useApi<{ suppressions: Suppression[] }>(`/api/ws/${ws.slug}/email/suppressions`);
  const act = useAction();
  if (settings.error)
    return (
      <Alert kind={settings.error.status === 403 ? "info" : "error"}>
        {settings.error.message}
      </Alert>
    );
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/campaigns`}>Back to email campaigns</Link>
      </p>
      <h1 style={{ margin: 0 }}>Sender and address</h1>
      {settings.data ? <SettingsForm initial={settings.data} /> : <p role="status">Loading…</p>}

      <section className="pb-card pb-stack" aria-labelledby="sup-h">
        <h2 id="sup-h" style={{ margin: 0 }}>
          Addresses we don&apos;t email
        </h2>
        <p className="pb-muted" style={{ margin: 0 }}>
          When an address bounces for good or someone marks an email as spam, we stop emailing it.
          You can lift a bounce once the person gives you a working address. Spam reports can&apos;t
          be lifted.
        </p>
        <Messages error={act.error} done={act.done} />
        {sup.data && !sup.data.suppressions.length && (
          <EmptyState title="Nothing here">Every address is getting your email.</EmptyState>
        )}
        {sup.data && sup.data.suppressions.length > 0 && (
          <ul className="pb-list">
            {sup.data.suppressions.map((s) => (
              <li key={s.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                <div>
                  <p style={{ margin: 0, fontWeight: 700 }}>{s.email}</p>
                  <p className="pb-muted" style={{ margin: 0 }}>
                    {s.reason === "bounce" ? "Bounced" : "Marked as spam"} on{" "}
                    {formatDate(s.createdAt)}
                  </p>
                </div>
                {s.reason === "bounce" && (
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    aria-label={`Start emailing ${s.email} again`}
                    disabled={act.busy}
                    onClick={() =>
                      void act.run(async () => {
                        await api(`/api/ws/${ws.slug}/email/suppressions/${s.id}`, {
                          method: "DELETE",
                        });
                        await sup.reload();
                        return `We'll email ${s.email} again.`;
                      })
                    }
                  >
                    Email again
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <EmailSettings />
    </WorkspacePage>
  );
}
