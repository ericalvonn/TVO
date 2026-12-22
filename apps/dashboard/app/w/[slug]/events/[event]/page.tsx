"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  Select,
  TextArea,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { fromLocalInput, toLocalInput, type EventDef, type Roster } from "@/lib/scheduling";

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

function blank(tz: string): EventDef {
  const start = new Date(Date.now() + 14 * 86_400_000);
  const local = toLocalInput(start.toISOString(), tz).slice(0, 10);
  return {
    title: "",
    description: "",
    startsAt: fromLocalInput(`${local}T18:00`, tz),
    endsAt: fromLocalInput(`${local}T20:00`, tz),
    location: "",
    capacity: null,
    waitlistEnabled: true,
    audience: "all",
    minAge: null,
    maxAge: null,
    priceCents: null,
    collectMedicalNotes: false,
    collectPickup: false,
    status: "draft",
    registrationClosesAt: null,
  };
}

function Editor({
  initial,
  isNew,
  tz,
  onSaved,
}: {
  initial: EventDef;
  isNew: boolean;
  tz: string;
  onSaved: (slug: string) => void;
}) {
  const ws = useWs();
  const act = useAction();
  const [e, setE] = useState(initial);
  const [price, setPrice] = useState(
    initial.priceCents ? (initial.priceCents / 100).toFixed(2) : "",
  );
  const up = (p: Partial<EventDef>) => setE({ ...e, ...p });
  const optNum = (v: string) => (v.trim() === "" ? null : Math.max(0, Math.round(Number(v))));
  const youth = e.audience === "youth";
  return (
    <form
      className="pb-stack"
      aria-label={isNew ? "New event" : `Edit ${initial.title}`}
      onSubmit={(ev) => {
        ev.preventDefault();
        const key = isNew ? slugify(e.title) : initial.slug!;
        if (!key) return act.setError("Give the event a title.");
        void act.run(async () => {
          const body: Partial<EventDef> = { ...e };
          delete body.id;
          delete body.slug;
          await api(`/api/ws/${ws.slug}/events/${key}`, {
            method: "PUT",
            body: {
              ...body,
              priceCents: price.trim() ? Math.round(Number(price) * 100) : null,
              collectPickup: youth && e.collectPickup,
              minAge: youth ? e.minAge : null,
              maxAge: youth ? e.maxAge : null,
            },
          });
          onSaved(key);
        }, "Event saved.");
      }}
    >
      <Field
        label="Title (required)"
        value={e.title}
        onChange={(x) => up({ title: x.target.value })}
      />
      <TextArea
        label="What to expect"
        value={e.description}
        onChange={(x) => up({ description: x.target.value })}
      />
      <div className="pb-grid">
        <Field
          label="Starts"
          type="datetime-local"
          value={toLocalInput(e.startsAt, tz)}
          onChange={(x) => x.target.value && up({ startsAt: fromLocalInput(x.target.value, tz) })}
        />
        <Field
          label="Ends"
          type="datetime-local"
          value={toLocalInput(e.endsAt, tz)}
          onChange={(x) => x.target.value && up({ endsAt: fromLocalInput(x.target.value, tz) })}
        />
        <Field
          label="Where"
          value={e.location}
          onChange={(x) => up({ location: x.target.value })}
        />
        <Field
          label="Spots (leave empty for no limit)"
          type="number"
          min={1}
          value={e.capacity ?? ""}
          onChange={(x) => up({ capacity: optNum(x.target.value) })}
        />
        <Field
          label="Fee per person in dollars (optional)"
          hint="Shown to families. Online payment comes later."
          inputMode="decimal"
          value={price}
          onChange={(x) => setPrice(x.target.value)}
        />
        <Select
          label="Who it's for"
          value={e.audience}
          onChange={(x) => up({ audience: x.target.value as EventDef["audience"] })}
        >
          <option value="all">Everyone</option>
          <option value="adults">Adults</option>
          <option value="youth">Youth (registered by a parent or guardian)</option>
        </Select>
        {youth && (
          <>
            <Field
              label="Youngest age"
              type="number"
              min={0}
              max={17}
              value={e.minAge ?? ""}
              onChange={(x) => up({ minAge: optNum(x.target.value) })}
            />
            <Field
              label="Oldest age"
              type="number"
              min={0}
              max={17}
              value={e.maxAge ?? ""}
              onChange={(x) => up({ maxAge: optNum(x.target.value) })}
            />
          </>
        )}
      </div>
      <Checkbox
        label="Keep a waitlist when it's full"
        hint="When someone cancels, the next family in line gets the spot and an email."
        checked={e.waitlistEnabled}
        onChange={(x) => up({ waitlistEnabled: x.target.checked })}
      />
      {youth && (
        <>
          <Checkbox
            label="Ask for allergies or medical notes"
            hint="Only ask if your staff need it to keep children safe. Only your team sees it."
            checked={e.collectMedicalNotes}
            onChange={(x) => up({ collectMedicalNotes: x.target.checked })}
          />
          <Checkbox
            label="Ask who will pick each child up"
            checked={e.collectPickup}
            onChange={(x) => up({ collectPickup: x.target.checked })}
          />
        </>
      )}
      <Select
        label="Status"
        value={e.status}
        onChange={(x) => up({ status: x.target.value as EventDef["status"] })}
      >
        <option value="draft">Draft — only your team sees it</option>
        <option value="published">Open for registration</option>
        <option value="cancelled">Cancelled</option>
      </Select>
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          {isNew ? "Create event" : "Save event"}
        </button>
      </div>
    </form>
  );
}

function RosterSummary({ slug }: { slug: string }) {
  const ws = useWs();
  const act = useAction();
  const { data, error, reload } = useApi<Roster>(`/api/ws/${ws.slug}/events/${slug}/roster`);
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!data) return <p role="status">Loading the roster…</p>;
  const by = (s: string) => data.participants.filter((p) => p.status === s);
  const confirmed = by("confirmed");
  const waiting = by("waitlisted");
  const here = confirmed.filter((p) => p.checkedInAt).length;
  const regs = new Map<string, typeof data.participants>();
  for (const p of data.participants.filter((x) => x.status !== "cancelled")) {
    if (!regs.has(p.registrationId)) regs.set(p.registrationId, []);
    regs.get(p.registrationId)!.push(p);
  }
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <strong>{confirmed.length}</strong> registered
        {data.event.capacity !== null && ` of ${data.event.capacity}`} ·{" "}
        <strong>{waiting.length}</strong> waiting · <strong>{here}</strong> checked in
      </p>
      <Link
        href={`${ws.base}/events/${slug}/check-in`}
        className="pb-button"
        style={{ alignSelf: "flex-start" }}
      >
        Open check-in
      </Link>
      {regs.size === 0 && <p className="pb-muted">No registrations yet.</p>}
      <ul className="pb-list">
        {[...regs.entries()].map(([rid, people]) => (
          <li key={rid}>
            <p style={{ margin: 0, fontWeight: 700 }}>
              {people.map((p) => `${p.firstName} ${p.lastName}`.trim()).join(", ")}
              {people[0]!.status === "waitlisted" && (
                <>
                  {" "}
                  <span className="pb-badge pb-badge--warn">Waitlist</span>
                </>
              )}
              {people[0]!.paymentStatus === "due" && (
                <>
                  {" "}
                  <span className="pb-badge pb-badge--warn">Fee due</span>
                </>
              )}
            </p>
            <p className="pb-muted" style={{ margin: 0 }}>
              Registered by {people[0]!.registrant || "them"}
              {people.some((p) => p.isMinor) &&
                people[0]!.pickupName &&
                ` · Pickup: ${people[0]!.pickupName} ${people[0]!.pickupPhone}`}
            </p>
            {data.manage && (
              <button
                type="button"
                className="pb-link-button"
                disabled={act.busy}
                onClick={() =>
                  void act.run(async () => {
                    await api(`/api/ws/${ws.slug}/registrations/${rid}/cancel`, { body: {} });
                    await reload();
                  }, "Registration cancelled. If there was a waitlist, the next family moved up.")
                }
              >
                Cancel this registration
              </button>
            )}
          </li>
        ))}
      </ul>
      <Messages error={act.error} done={act.done} />
      {data.event.priceCents ? (
        <p className="pb-muted">Fee: {formatMoney(data.event.priceCents)} per person.</p>
      ) : null}
    </div>
  );
}

function EventPage({ eventSlug }: { eventSlug: string }) {
  const ws = useWs();
  const router = useRouter();
  const isNew = eventSlug === "new";
  const tz = ws.info.org.timezone;
  const { data, error, reload } = useApi<{ manage: boolean; event: EventDef }>(
    isNew ? null : `/api/ws/${ws.slug}/events/${eventSlug}`,
  );
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "https://API_HOST";
  if (isNew && !ws.manage) return <Alert kind="info">Only owners and managers plan events.</Alert>;
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!isNew && !data) return <p role="status">Loading…</p>;
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/events`}>← All events</Link>
      </p>
      <h1 style={{ margin: 0 }}>{isNew ? "Plan an event" : data!.event.title}</h1>
      {!isNew && (
        <section className="pb-card" aria-labelledby="roster-h">
          <h2 id="roster-h">Who&apos;s coming</h2>
          <RosterSummary slug={eventSlug} />
        </section>
      )}
      {(isNew || data!.manage) && (
        <section className="pb-card" aria-labelledby="edit-h">
          <h2 id="edit-h">{isNew ? "Details" : "Edit details"}</h2>
          <Editor
            initial={isNew ? blank(tz) : data!.event}
            isNew={isNew}
            tz={tz}
            onSaved={(s) => (isNew ? router.push(`${ws.base}/events/${s}`) : void reload())}
          />
        </section>
      )}
      {!isNew && data!.manage && data!.event.status === "published" && (
        <section className="pb-card" aria-labelledby="embed-h">
          <h2 id="embed-h">Put registration on your website</h2>
          <TextArea
            label="Event registration embed code"
            readOnly
            rows={3}
            value={`<div data-pb-events data-org="${ws.slug}" data-event="${eventSlug}"></div>\n<script src="${apiUrl}/widgets/events.js" async></script>`}
            onFocus={(x) => x.currentTarget.select()}
          />
          <p className="pb-muted" style={{ margin: 0 }}>
            Leave out data-event to list all your upcoming events.
          </p>
        </section>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; event: string }> }) {
  const { slug, event } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <EventPage eventSlug={event} />
    </WorkspacePage>
  );
}
