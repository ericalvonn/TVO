"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, use } from "react";
import { ContactMessages } from "@/components/Messaging";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, EmptyState, formatDate, useApi } from "@/components/ui";

interface ThreadRow {
  id: string;
  contactId: string;
  contactName: string;
  lastMessageAt: string | null;
  preview: string;
  lastDirection: "inbound" | "outbound" | null;
  unread: number;
}

function Inbox() {
  const ws = useWs();
  const selected = useSearchParams().get("c");
  const { data, error, reload } = useApi<{ threads: ThreadRow[] }>(`/api/ws/${ws.slug}/inbox`);
  if (error)
    return (
      <Alert kind={error.status === 403 ? "info" : "error"}>
        {error.status === 403
          ? error.code === "module_off"
            ? "Messaging isn't part of your plan yet."
            : "Messages aren't available to your role."
          : error.message}
      </Alert>
    );
  const current = data?.threads.find((t) => t.contactId === selected);
  return (
    <div className="pb-stack">
      <h1 style={{ margin: 0 }}>Inbox</h1>
      <p className="pb-muted" style={{ margin: 0 }}>
        Conversations with the people you work with, by email and in their portal. You see the
        people you&apos;re allowed to message.
      </p>
      <div className="pb-split">
        <nav aria-label="Conversations" className="pb-card" style={{ padding: 0 }}>
          {data && !data.threads.length && (
            <EmptyState title="No conversations yet">
              Start one from a contact&apos;s page.
            </EmptyState>
          )}
          <ul className="pb-list" style={{ margin: 0 }}>
            {(data?.threads ?? []).map((t) => (
              <li key={t.id} style={{ padding: 0 }}>
                <Link
                  href={`?c=${t.contactId}`}
                  aria-current={t.contactId === selected ? "page" : undefined}
                  className="pb-thread-link"
                  style={{
                    display: "block",
                    padding: "12px 16px",
                    minHeight: 44,
                    textDecoration: "none",
                    color: "inherit",
                    background: t.contactId === selected ? "var(--pb-cream)" : undefined,
                  }}
                >
                  <span style={{ fontWeight: 700 }}>{t.contactName}</span>
                  {t.unread > 0 && (
                    <span className="pb-badge pb-badge--warn" style={{ marginLeft: 8 }}>
                      {t.unread} new
                    </span>
                  )}
                  <span className="pb-muted" style={{ display: "block", fontSize: 14 }}>
                    {t.lastDirection === "outbound" ? "You: " : ""}
                    {t.preview || "No messages yet"}
                  </span>
                  {t.lastMessageAt && (
                    <span className="pb-muted" style={{ display: "block", fontSize: 13 }}>
                      {formatDate(t.lastMessageAt)}
                    </span>
                  )}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <section aria-label="Conversation" className="pb-stack">
          {selected ? (
            <>
              <h2 style={{ margin: 0 }}>
                {current ? (
                  <Link href={`${ws.base}/contacts/${selected}`}>{current.contactName}</Link>
                ) : (
                  "Conversation"
                )}
              </h2>
              <ContactMessages
                key={selected}
                contactId={selected}
                onChanged={() => void reload()}
              />
            </>
          ) : (
            <p className="pb-muted">Choose a conversation to read it.</p>
          )}
        </section>
      </div>
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Suspense fallback={<p role="status">Loading…</p>}>
        <Inbox />
      </Suspense>
    </WorkspacePage>
  );
}
