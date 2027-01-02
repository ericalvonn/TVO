"use client";

import Link from "next/link";
import { use, useState } from "react";
import { SavedTexts } from "@/components/SavedTexts";
import { STAGE, clock, phone, type SmsStatus } from "@/components/Texting";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  PageHead,
  Stat,
  Toggle,
  formatDay,
  formatMoney,
  useApi,
} from "@/components/ui";
import { TextGroup } from "@/components/TextGroup";
import { WriteToOne } from "@/components/WriteToOne";

interface Text {
  id: string;
  direction: "outbound" | "inbound";
  purpose: string;
  status: string;
  skipReason: string | null;
  keyword: string | null;
  body: string;
  number: string;
  error: string | null;
  created_at: string;
  sentAt: string | null;
  sendAfter: string | null;
  contactName: string | null;
  contactId: string | null;
}
interface Log {
  month: {
    sent: number;
    failed: number;
    received: number;
    optOuts: number;
    segments: number;
    costCents: number;
  };
  messages: Text[];
}

const PURPOSE: Record<string, string> = {
  reminder: "Reminder",
  confirmation: "Confirmation",
  message: "Message",
  keyword_reply: "Automatic reply",
  reply: "Reply from them",
};
const STATUS: Record<string, string> = {
  queued: "Waiting",
  sent: "Sent",
  delivered: "Delivered",
  failed: "Didn't go through",
  received: "Received",
  skipped: "Not sent",
};
const SKIP: Record<string, string> = {
  quiet_hours: "it would have arrived too late, after quiet hours",
  opted_out: "they asked for no more texts",
  expired: "it was no longer needed",
  not_ready: "texting was off",
};
const KEYWORD: Record<string, string> = {
  stop: "Asked to stop texts",
  start: "Asked to get texts again",
  help: "Asked for help",
};

function TextingPage() {
  const ws = useWs();
  const r = useApi<{ status: SmsStatus; log: Log }>(`/api/ws/${ws.slug}/texting`);
  const d = r.data;
  const [to, setTo] = useState<"group" | "one">("group");
  return (
    <div className="pb-stack">
      <PageHead title="Texting">
        Text one person, or a group about something they signed up for. Texts only go to people who
        said yes, and anyone can reply STOP.
      </PageHead>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {d && (
        <>
          {d.status.ready && (
            <>
              <Toggle
                label="Who to text"
                value={to}
                options={[
                  ["group", "A group"],
                  ["one", "One person"],
                ]}
                onChange={setTo}
              />
              {to === "group" ? (
                <TextGroup status={d.status} onSent={() => void r.reload()} />
              ) : (
                <WriteToOne channel="sms" />
              )}
            </>
          )}
          <section
            className={`pb-card pb-stack${d.status.ready ? "" : " d-teal"}`}
            aria-labelledby="status-h"
          >
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <h2 id="status-h" style={{ margin: 0 }}>
                {d.status.ready ? "Texting is on" : "Texting is being set up"}
              </h2>
              <span className={`pb-badge${d.status.ready ? "" : " pb-badge--warn"}`}>
                {STAGE[d.status.stage].label}
              </span>
            </div>
            {!d.status.ready && <p style={{ margin: 0 }}>{STAGE[d.status.stage].detail}</p>}
            {!d.status.ready && (
              <p className="pb-muted" style={{ margin: 0 }}>
                Carriers require every business to register before it texts customers. The studio
                handles it for you. Until then, reminders go by email.
              </p>
            )}
            <dl className="pb-facts" style={{ margin: 0 }}>
              {d.status.sendingNumber && (
                <>
                  <dt>Texts come from</dt>
                  <dd>{phone(d.status.sendingNumber)}</dd>
                </>
              )}
              <dt>Quiet hours</dt>
              <dd>
                No texts from {clock(d.status.quietStart)} to {clock(d.status.quietEnd)}, your time
              </dd>
            </dl>
            <p className="pb-muted" style={{ margin: 0 }}>
              Texting is billed at cost plus 20% on your monthly invoice.
            </p>
            <p style={{ margin: 0 }}>
              <Link href={`${ws.base}/automations`}>See what goes out automatically</Link>
            </p>
          </section>

          <section className="pb-stack" aria-labelledby="month-h">
            <h2 id="month-h" style={{ margin: 0 }}>
              This month
            </h2>
            <div className="d-stats">
              <Stat icon="send" label="Texts sent" value={d.log.month.sent} />
              <Stat icon="mail" label="Texts received" value={d.log.month.received} />
              <Stat icon="shield" label="Asked to stop" value={d.log.month.optOuts} />
              <Stat
                icon="card"
                label="Cost so far"
                value={formatMoney(Math.round(Number(d.log.month.costCents) * 1.2))}
                note="With our 20%"
              />
            </div>
          </section>

          <section className="pb-stack" aria-labelledby="log-h">
            <h2 id="log-h" style={{ margin: 0 }}>
              Recent texts
            </h2>
            {!d.log.messages.length ? (
              <EmptyState title="No texts yet" />
            ) : (
              <table className="pb-table pb-table--stack">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Who</th>
                    <th scope="col">What</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {d.log.messages.map((m) => (
                    <tr key={m.id}>
                      <td data-label="When">{formatDay(m.sentAt ?? m.created_at)}</td>
                      <td data-label="Who">
                        {m.contactId && m.contactName ? (
                          <Link href={`${ws.base}/contacts/${m.contactId}`}>{m.contactName}</Link>
                        ) : (
                          phone(m.number)
                        )}
                      </td>
                      <td data-label="What">
                        <strong>{m.keyword ? KEYWORD[m.keyword] : PURPOSE[m.purpose]}</strong>
                        <br />
                        <span className="pb-muted">{m.body}</span>
                      </td>
                      <td data-label="Status">
                        {STATUS[m.status] ?? m.status}
                        {m.skipReason && (
                          <>
                            <br />
                            <span className="pb-muted">Because {SKIP[m.skipReason]}</span>
                          </>
                        )}
                        {m.status === "queued" && m.sendAfter && (
                          <>
                            <br />
                            <span className="pb-muted">Goes out after quiet hours</span>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          {ws.info.entitlements.modules.includes("messaging") && <SavedTexts slug={ws.slug} />}
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <TextingPage />
    </WorkspacePage>
  );
}
