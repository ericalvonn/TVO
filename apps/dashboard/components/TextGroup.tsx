"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/api";
import { dayHeading, timeOf } from "@/lib/scheduling";
import { clock, type SmsStatus } from "./Texting";
import { Alert, Messages, Select, TextArea, useAction, useApi } from "./ui";
import { useWs } from "./Workspace";

interface Group {
  key: string;
  kind: "event" | "day";
  label: string;
  startsAt: string;
  people: number;
  reachable: number;
}

/** One text to everyone signed up for an event, or booked on one day. */
export function TextGroup({ status, onSent }: { status: SmsStatus; onSent: () => void }) {
  const ws = useWs();
  const act = useAction();
  const r = useApi<{ timezone: string; groups: Group[] }>(`/api/ws/${ws.slug}/texting/groups`);
  const saved = useApi<{ texts: { id: string; name: string; body: string }[] }>(
    ws.info.entitlements.modules.includes("messaging") ? `/api/ws/${ws.slug}/saved-texts` : null,
  );
  const [key, setKey] = useState("");
  const [body, setBody] = useState("");
  const tz = ws.info.org.timezone;
  const groups = r.data?.groups ?? [];
  const g = groups.find((x) => x.key === key) ?? groups.find((x) => x.reachable) ?? groups[0];
  const name = (x: Group) =>
    x.kind === "event"
      ? `${x.label}, ${dayHeading(x.startsAt, tz)} at ${timeOf(x.startsAt, tz)}`
      : `Everyone booked on ${dayHeading(x.startsAt, tz)}`;
  const count = g ? `${g.reachable} ${g.reachable === 1 ? "person" : "people"}` : "";
  return (
    <section className="pb-card pb-stack" aria-labelledby="group-h">
      <h2 id="group-h" style={{ margin: 0 }}>
        Text a group
      </h2>
      <p className="pb-muted" style={{ margin: 0 }}>
        For updates about what they signed up for, like a time change. For news and offers,{" "}
        <Link href={`${ws.base}/campaigns`}>send an email</Link>: people agreed to texts about their
        bookings only.
      </p>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {r.data && !g && (
        <Alert kind="info">
          Nobody has a booking in the next two weeks or is signed up for a coming event.
        </Alert>
      )}
      {g && (
        <form
          className="pb-stack"
          aria-labelledby="group-h"
          onSubmit={(e) => {
            e.preventDefault();
            if (!window.confirm(`Send this text to ${count}?`)) return;
            void act.run(async () => {
              try {
                const { sent } = await api<{ sent: number }>(`/api/ws/${ws.slug}/texting/groups`, {
                  body: { group: g.key, body, people: g.reachable },
                });
                setBody("");
                onSent();
                return `On its way to ${sent} ${sent === 1 ? "person" : "people"}. Replies show up in your inbox.`;
              } finally {
                void r.reload();
              }
            });
          }}
        >
          <Select label="Who" value={g.key} onChange={(e) => setKey(e.target.value)}>
            {groups.map((x) => (
              <option key={x.key} value={x.key}>
                {name(x)}
              </option>
            ))}
          </Select>
          <p style={{ margin: 0 }} aria-live="polite">
            {g.reachable ? (
              <>
                <strong>{count}</strong> will get it
                {g.people > g.reachable &&
                  `. ${g.people - g.reachable} more ${g.people - g.reachable === 1 ? "hasn't" : "haven't"} said yes to texts`}
                .
              </>
            ) : (
              "Nobody in this group said yes to texts yet."
            )}
          </p>
          {saved.data && saved.data.texts.length > 0 && (
            <Select
              label="Start from a saved text (optional)"
              value=""
              onChange={(e) => {
                const t = saved.data!.texts.find((x) => x.id === e.target.value);
                if (t) setBody(t.body);
              }}
            >
              <option value="">Choose a saved text</option>
              {saved.data.texts.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </Select>
          )}
          <TextArea
            label="Your message"
            hint={`Up to 640 characters. Between ${clock(status.quietStart)} and ${clock(status.quietEnd)} it waits until quiet hours end.`}
            rows={4}
            required
            maxLength={640}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <Messages error={act.error} done={act.done} />
          <div>
            <button
              type="submit"
              className="pb-button"
              disabled={act.busy || !body.trim() || !g.reachable}
            >
              {g.reachable ? `Text ${count}` : "Text this group"}
            </button>
          </div>
        </form>
      )}
    </section>
  );
}
