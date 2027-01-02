"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  PageHead,
  Toggle,
  Select,
  formatDate,
  useAction,
  useApi,
} from "@/components/ui";
import { Newsletters } from "@/components/Newsletters";
import { WriteToOne } from "@/components/WriteToOne";
import { api } from "@/lib/api";
import { STATUS_LABEL, quotaText, type Campaign, type Quota } from "@/lib/campaigns";

type Row = Campaign & { sent: number; opened: number; unsubscribed: number };

function Campaigns() {
  const ws = useWs();
  const router = useRouter();
  const { data, error } = useApi<{ campaigns: Row[]; quota: Quota; canApprove: boolean }>(
    `/api/ws/${ws.slug}/campaigns`,
  );
  const templates = useApi<{ templates: { id: string; name: string }[] }>(
    `/api/ws/${ws.slug}/templates`,
  );
  const settings = useApi<{ ready: boolean }>(`/api/ws/${ws.slug}/email/settings`);
  const [name, setName] = useState("");
  const [templateId, setTemplateId] = useState("");
  const act = useAction();
  const [to, setTo] = useState<"group" | "one">("group");

  if (error)
    return (
      <Alert kind={error.status === 403 ? "info" : "error"}>
        {error.status === 403
          ? error.code === "module_off"
            ? "Email campaigns aren't part of your plan yet. Ask the studio about adding them."
            : "Owners and managers write email campaigns."
          : error.message}
      </Alert>
    );
  const waiting = (data?.campaigns ?? []).filter(
    (c) => c.status === "pending_approval" && !c.newsletter,
  );
  return (
    <div className="pb-stack">
      <PageHead
        title="Email"
        actions={
          <>
            <Link className="pb-button pb-button--quiet" href={`${ws.base}/campaigns/templates`}>
              Templates
            </Link>
            <Link className="pb-button pb-button--quiet" href={`${ws.base}/campaigns/settings`}>
              Sender and address
            </Link>
          </>
        }
      >
        Your custom newsletter, and messages to a whole group or one person.
      </PageHead>
      <Newsletters />
      <h2 style={{ marginBottom: 0 }}>Write an email yourself</h2>
      <Toggle
        label="Who to write to"
        value={to}
        options={[
          ["group", "A group"],
          ["one", "One person"],
        ]}
        onChange={setTo}
      />
      {to === "one" && <WriteToOne channel="email" />}
      {to === "group" && (
        <>
          {data && (
            <p className="pb-muted" style={{ margin: 0 }}>
              {quotaText(data.quota)}. Nothing is sent until the owner approves it.
            </p>
          )}
          {settings.data && !settings.data.ready && (
            <Alert kind="info">
              Before a campaign can go out, add your mailing address.{" "}
              <Link href={`${ws.base}/campaigns/settings`}>Add your sender details</Link>
            </Alert>
          )}
          {data?.canApprove && waiting.length > 0 && (
            <Alert kind="info">
              {waiting.length === 1 ? "One campaign is" : `${waiting.length} campaigns are`} waiting
              for your approval.
            </Alert>
          )}

          <form
            className="pb-card pb-stack"
            aria-label="Write to a group"
            onSubmit={(e) => {
              e.preventDefault();
              void act.run(async () => {
                const r = await api<{ id: string }>(`/api/ws/${ws.slug}/campaigns`, {
                  body: { name, ...(templateId ? { templateId } : {}) },
                });
                router.push(`${ws.base}/campaigns/${r.id}`);
              });
            }}
          >
            <h2 style={{ margin: 0 }}>Write to a group</h2>
            <p className="pb-muted" style={{ margin: 0 }}>
              You choose who gets it on the next page: everyone who said yes to your news, a saved
              list, or people with certain tags.
            </p>
            <div className="pb-grid">
              <Field
                label="Name (only your team sees it)"
                placeholder="March specials"
                required
                maxLength={120}
                value={name}
                onChange={(e) => setName(e.target.value)}
              />
              <Select
                label="Start from"
                value={templateId}
                onChange={(e) => setTemplateId(e.target.value)}
              >
                <option value="">A blank email</option>
                {(templates.data?.templates ?? []).map((t) => (
                  <option key={t.id} value={t.id}>
                    Template: {t.name}
                  </option>
                ))}
              </Select>
            </div>
            <Messages error={act.error} done={act.done} />
            <div>
              <button
                type="submit"
                className="pb-button pb-button--accent"
                disabled={act.busy || !name.trim()}
              >
                Write the email
              </button>
            </div>
          </form>

          {data && !data.campaigns.length && (
            <EmptyState title="No group emails yet">
              Start one above. You can preview it and send yourself a test first.
            </EmptyState>
          )}
          {data && data.campaigns.length > 0 && (
            <ul className="pb-list pb-card">
              {data.campaigns.map((c) => (
                <li key={c.id}>
                  <p style={{ margin: 0, fontWeight: 700 }}>
                    <Link href={`${ws.base}/campaigns/${c.id}`}>{c.name}</Link>{" "}
                    <span
                      className={`pb-badge${c.status === "pending_approval" ? " pb-badge--warn" : ""}`}
                    >
                      {STATUS_LABEL[c.status]}
                    </span>
                  </p>
                  <p className="pb-muted" style={{ margin: 0 }}>
                    {c.subject || "No subject yet"}
                    {c.status === "sent" && c.finishedAt
                      ? ` · Sent ${formatDate(c.finishedAt)} to ${c.sent} · ${c.opened} opened · ${c.unsubscribed} unsubscribed`
                      : c.status === "scheduled" && c.sendAt
                        ? ` · Goes out ${formatDate(c.sendAt)}`
                        : ` · Updated ${formatDate(c.updatedAt)}`}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Campaigns />
    </WorkspacePage>
  );
}
