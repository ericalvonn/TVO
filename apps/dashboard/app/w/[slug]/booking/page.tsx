"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Checkbox,
  EmptyState,
  Field,
  Messages,
  Select,
  TextArea,
  formatDate,
  formatDay,
  formatMinutes,
  formatMoney,
  useAction,
  useApi,
  PageHead,
} from "@/components/ui";
import { api } from "@/lib/api";
import {
  LOCATION_LABELS,
  WEEKDAYS,
  isoDay,
  zoneName,
  type BookingPerson,
  type BookingSetup,
  type Service,
} from "@/lib/scheduling";

const CALENDAR_MESSAGES: Record<string, { kind: "success" | "error" | "info"; text: string }> = {
  connected: {
    kind: "success",
    text: "Your calendar is connected. New bookings will appear on it, and busy times there block booking.",
  },
  declined: {
    kind: "info",
    text: "The calendar wasn't connected because access wasn't allowed. You can try again any time.",
  },
  expired: { kind: "error", text: "That sign-in link expired. Please start connecting again." },
  failed: { kind: "error", text: "We couldn't connect that calendar. Please try again." },
};

const REMINDER_CHOICES = [
  { minutes: 10080, label: "1 week before" },
  { minutes: 2880, label: "2 days before" },
  { minutes: 1440, label: "24 hours before" },
  { minutes: 120, label: "2 hours before" },
  { minutes: 60, label: "1 hour before" },
];

const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);

function CalendarPanel({
  setup,
  person,
  reload,
}: {
  setup: BookingSetup;
  person: BookingPerson;
  reload: () => void;
}) {
  const ws = useWs();
  const act = useAction();
  const mine = person.id === setup.me;
  const c = person.calendar;
  if (!setup.calendarSync)
    return <p className="pb-muted">Calendar sync isn&apos;t part of this plan.</p>;
  return (
    <div className="pb-stack">
      {c ? (
        <>
          <p style={{ margin: 0 }}>
            {c.status === "connected" ? "Connected to " : "Needs attention: "}
            <strong>
              {setup.calendars.find((x) => x.name === c.provider)?.label ?? c.provider}
            </strong>
            {c.accountEmail && ` (${c.accountEmail})`}
          </p>
          {c.status === "error" && (
            <Alert kind="error">
              {c.lastError ?? "The calendar stopped answering. Please reconnect it."}
            </Alert>
          )}
          <p className="pb-muted" style={{ margin: 0 }}>
            {c.lastSyncedAt
              ? `Busy times last checked ${formatDate(c.lastSyncedAt)}.`
              : "Busy times will be checked shortly."}
          </p>
        </>
      ) : (
        <p style={{ margin: 0 }}>
          {mine ? "Your calendar isn't connected." : "Not connected."} Bookings still work; they
          just won&apos;t appear on a calendar.
        </p>
      )}
      <div className="pb-row">
        {mine &&
          setup.calendars.map((p) => (
            <button
              key={p.name}
              type="button"
              className={`pb-button${c ? " pb-button--quiet" : " pb-button--accent"}`}
              disabled={act.busy}
              onClick={() =>
                void act.run(async () => {
                  const r = await api<{ url: string }>(
                    `/api/ws/${ws.slug}/calendar/${p.name}/connect`,
                    { body: {} },
                  );
                  window.location.assign(r.url);
                })
              }
            >
              {c ? `Reconnect with ${p.label}` : `Connect ${p.label}`}
            </button>
          ))}
        {c && (mine || setup.manage) && (
          <button
            type="button"
            className="pb-button pb-button--quiet"
            disabled={act.busy}
            onClick={() =>
              void act.run(async () => {
                await api(`/api/ws/${ws.slug}/calendar${mine ? "" : `?user=${person.id}`}`, {
                  method: "DELETE",
                });
                reload();
              }, "Disconnected. We removed the stored access.")
            }
          >
            Disconnect calendar
          </button>
        )}
      </div>
      {mine && !setup.calendars.length && (
        <p className="pb-muted">No calendar providers are set up yet.</p>
      )}
      <Messages error={act.error} done={act.done} />
    </div>
  );
}

function HoursEditor({ person, reload }: { person: BookingPerson; reload: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [hours, setHours] = useState(person.hours);
  const set = (i: number, patch: Partial<BookingPerson["hours"][number]>) =>
    setHours(hours.map((h, j) => (j === i ? { ...h, ...patch } : h)));
  return (
    <form
      className="pb-stack"
      aria-label={`Hours for ${person.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(`/api/ws/${ws.slug}/hours/${person.id}`, { method: "PUT", body: { hours } });
          reload();
        }, "Hours saved.");
      }}
    >
      {WEEKDAYS.map((name, wd) => {
        const ranges = hours.map((h, i) => ({ h, i })).filter((x) => x.h.weekday === wd);
        return (
          <fieldset key={wd} style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 700 }}>{name}</legend>
            {!ranges.length && (
              <p className="pb-muted" style={{ margin: "4px 0" }}>
                Not available
              </p>
            )}
            {ranges.map(({ h, i }) => (
              <div key={i} className="pb-row" style={{ alignItems: "flex-end" }}>
                <Field
                  label="From"
                  type="time"
                  value={h.start}
                  onChange={(e) => set(i, { start: e.target.value })}
                />
                <Field
                  label="Until"
                  type="time"
                  value={h.end}
                  onChange={(e) => set(i, { end: e.target.value })}
                />
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => setHours(hours.filter((_, j) => j !== i))}
                >
                  Remove {name} {h.start}–{h.end}
                </button>
              </div>
            ))}
            <button
              type="button"
              className="pb-link-button"
              onClick={() => setHours([...hours, { weekday: wd, start: "09:00", end: "17:00" }])}
            >
              Add hours on {name}
            </button>
          </fieldset>
        );
      })}
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Save hours for {person.name}
        </button>
      </div>
    </form>
  );
}

const blankService = (): Service => ({
  id: "",
  slug: "",
  name: "",
  description: "",
  durationMinutes: 30,
  bufferBeforeMinutes: 0,
  bufferAfterMinutes: 0,
  travelMinutes: 0,
  priceCents: null,
  locationType: "video",
  locationDetails: "",
  minNoticeMinutes: 120,
  maxDaysAhead: 60,
  slotStepMinutes: 30,
  isPublic: true,
  status: "active",
  staff: [],
});

function ServiceEditor({
  setup,
  initial,
  onDone,
}: {
  setup: BookingSetup;
  initial: Service;
  onDone: () => void;
}) {
  const ws = useWs();
  const act = useAction();
  const [s, setS] = useState(initial);
  const [price, setPrice] = useState(
    initial.priceCents ? (initial.priceCents / 100).toFixed(2) : "",
  );
  const isNew = !initial.id;
  const num = (v: string) => (v === "" ? 0 : Math.max(0, Math.round(Number(v))));
  const up = (patch: Partial<Service>) => setS({ ...s, ...patch });
  return (
    <form
      className="pb-stack"
      aria-label={isNew ? "New service" : `Edit ${initial.name}`}
      onSubmit={(e) => {
        e.preventDefault();
        const key = isNew ? slugify(s.name) : s.slug;
        if (!key) return act.setError("Give the service a name.");
        void act.run(async () => {
          await api(`/api/ws/${ws.slug}/services/${key}`, {
            method: "PUT",
            body: {
              ...s,
              travelMinutes: s.locationType === "travel" ? s.travelMinutes : 0,
              priceCents: price.trim() ? Math.round(Number(price) * 100) : null,
            },
          });
          onDone();
        }, "Service saved.");
      }}
    >
      <Field
        label="Name (required)"
        value={s.name}
        onChange={(e) => up({ name: e.target.value })}
      />
      <TextArea
        label="What they get"
        hint="Shown on the booking page."
        value={s.description}
        onChange={(e) => up({ description: e.target.value })}
      />
      <div className="pb-grid">
        <Field
          label="Length in minutes"
          type="number"
          min={5}
          value={s.durationMinutes}
          onChange={(e) => up({ durationMinutes: num(e.target.value) })}
        />
        <Select
          label="Where it happens"
          value={s.locationType}
          onChange={(e) => up({ locationType: e.target.value as Service["locationType"] })}
        >
          {Object.entries(LOCATION_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        {s.locationType !== "travel" && (
          <Field
            label="Address, link or phone details"
            hint="Sent in the confirmation."
            value={s.locationDetails}
            onChange={(e) => up({ locationDetails: e.target.value })}
          />
        )}
        {s.locationType === "travel" && (
          <Field
            label="Travel time each way, in minutes"
            type="number"
            min={0}
            value={s.travelMinutes}
            onChange={(e) => up({ travelMinutes: num(e.target.value) })}
          />
        )}
        <Field
          label="Break before, in minutes"
          type="number"
          min={0}
          value={s.bufferBeforeMinutes}
          onChange={(e) => up({ bufferBeforeMinutes: num(e.target.value) })}
        />
        <Field
          label="Break after, in minutes"
          type="number"
          min={0}
          value={s.bufferAfterMinutes}
          onChange={(e) => up({ bufferAfterMinutes: num(e.target.value) })}
        />
        <Field
          label="Price in dollars (optional)"
          hint="Leave empty if it's free. Payment comes later."
          inputMode="decimal"
          value={price}
          onChange={(e) => setPrice(e.target.value)}
        />
        <Field
          label="Minimum notice, in hours"
          type="number"
          min={0}
          value={Math.round(s.minNoticeMinutes / 60)}
          onChange={(e) => up({ minNoticeMinutes: num(e.target.value) * 60 })}
        />
        <Field
          label="Book up to this many days ahead"
          type="number"
          min={1}
          value={s.maxDaysAhead}
          onChange={(e) => up({ maxDaysAhead: Math.max(1, num(e.target.value)) })}
        />
        <Select
          label="Start times every"
          value={s.slotStepMinutes}
          onChange={(e) => up({ slotStepMinutes: Number(e.target.value) })}
        >
          {[5, 10, 15, 20, 30, 45, 60, 90, 120].map((n) => (
            <option key={n} value={n}>
              {formatMinutes(n)}
            </option>
          ))}
        </Select>
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontWeight: 700, marginBottom: 6 }}>Who offers it</legend>
        {setup.people.map((p) => (
          <Checkbox
            key={p.id}
            label={p.name}
            checked={s.staff.includes(p.id)}
            onChange={(e) =>
              up({
                staff: e.target.checked ? [...s.staff, p.id] : s.staff.filter((x) => x !== p.id),
              })
            }
          />
        ))}
      </fieldset>
      <Checkbox
        label="Anyone can book it online"
        hint="Turn off for services only your team books."
        checked={s.isPublic}
        onChange={(e) => up({ isPublic: e.target.checked })}
      />
      {!isNew && (
        <Checkbox
          label="Retired: hide it and stop new bookings"
          checked={s.status === "archived"}
          onChange={(e) => up({ status: e.target.checked ? "archived" : "active" })}
        />
      )}
      <Messages error={act.error} done={act.done} />
      <div className="pb-row">
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          {isNew ? "Add service" : `Save ${initial.name}`}
        </button>
        <button type="button" className="pb-button pb-button--quiet" onClick={onDone}>
          Close without saving
        </button>
      </div>
    </form>
  );
}

function Services({ setup, reload }: { setup: BookingSetup; reload: () => void }) {
  const [editing, setEditing] = useState<Service | null>(null);
  const name = (id: string) => setup.people.find((p) => p.id === id)?.name ?? "Someone";
  if (editing)
    return (
      <ServiceEditor
        setup={setup}
        initial={editing}
        onDone={() => {
          setEditing(null);
          reload();
        }}
      />
    );
  return (
    <div className="pb-stack">
      {!setup.services.length && (
        <EmptyState title="No services yet">
          Add what people can book, like a consultation or a visit.
        </EmptyState>
      )}
      <ul className="pb-list">
        {setup.services.map((s) => (
          <li key={s.id} className="pb-row" style={{ justifyContent: "space-between" }}>
            <div>
              <p style={{ margin: 0, fontWeight: 700 }}>
                {s.name}{" "}
                {s.status === "archived" && (
                  <span className="pb-badge pb-badge--warn">Retired</span>
                )}{" "}
                {!s.isPublic && <span className="pb-badge">Team books only</span>}
              </p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {formatMinutes(s.durationMinutes)} · {LOCATION_LABELS[s.locationType]} ·{" "}
                {s.priceCents ? formatMoney(s.priceCents) : "Free"} ·{" "}
                {s.staff.length
                  ? s.staff.map(name).join(", ")
                  : "No one offers it yet, so it can't be booked"}
              </p>
            </div>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => setEditing(s)}
            >
              Edit {s.name}
            </button>
          </li>
        ))}
      </ul>
      <div>
        <button type="button" className="pb-button" onClick={() => setEditing(blankService())}>
          Add a service
        </button>
      </div>
    </div>
  );
}

function DaysOff({ setup, reload }: { setup: BookingSetup; reload: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [startsOn, setStart] = useState(isoDay(setup.timezone, 1));
  const [endsOn, setEnd] = useState(isoDay(setup.timezone, 1));
  const [who, setWho] = useState<string>(setup.manage ? "" : setup.me);
  const [reason, setReason] = useState("");
  const name = (id: string | null) =>
    id ? (setup.people.find((p) => p.id === id)?.name ?? "Someone") : "Everyone";
  return (
    <div className="pb-stack">
      {setup.blackouts.length ? (
        <ul className="pb-list">
          {setup.blackouts.map((b) => (
            <li key={b.id} className="pb-row" style={{ justifyContent: "space-between" }}>
              <span>
                <strong>
                  {b.startsOn === b.endsOn
                    ? formatDay(b.startsOn)
                    : `${formatDay(b.startsOn)} – ${formatDay(b.endsOn)}`}
                </strong>
                {" · "}
                {name(b.userId)}
                {b.reason && ` · ${b.reason}`}
              </span>
              {(setup.manage || b.userId === setup.me) && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  disabled={act.busy}
                  onClick={() =>
                    void act.run(async () => {
                      await api(`/api/ws/${ws.slug}/blackouts/${b.id}`, { method: "DELETE" });
                      reload();
                    }, "Day off removed. Those times are open again.")
                  }
                >
                  Remove day off {formatDay(b.startsOn)}
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : (
        <p className="pb-muted">No days off coming up.</p>
      )}
      <form
        className="pb-stack"
        aria-label="Add days off"
        onSubmit={(e) => {
          e.preventDefault();
          void act.run(async () => {
            await api(`/api/ws/${ws.slug}/blackouts`, {
              body: { userId: who || null, startsOn, endsOn, reason },
            });
            setReason("");
            reload();
          }, "Days off added. No one can book those days.");
        }}
      >
        <div className="pb-grid">
          <Field
            label="First day off"
            type="date"
            value={startsOn}
            onChange={(e) => {
              setStart(e.target.value);
              if (e.target.value > endsOn) setEnd(e.target.value);
            }}
          />
          <Field
            label="Last day off"
            type="date"
            value={endsOn}
            min={startsOn}
            onChange={(e) => setEnd(e.target.value)}
          />
          {setup.manage ? (
            <Select label="Who is off" value={who} onChange={(e) => setWho(e.target.value)}>
              <option value="">Everyone (closed)</option>
              {setup.people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          ) : null}
          <Field
            label="Reason (optional)"
            hint="Only your team sees this."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
        </div>
        <Messages error={act.error} done={act.done} />
        <div>
          <button type="submit" className="pb-button" disabled={act.busy}>
            Add days off
          </button>
        </div>
      </form>
    </div>
  );
}

function Reminders({ setup, reload }: { setup: BookingSetup; reload: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [picked, setPicked] = useState<number[]>(setup.reminderMinutes);
  return (
    <form
      className="pb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(`/api/ws/${ws.slug}/booking/settings`, {
            method: "PUT",
            body: { reminderMinutes: picked },
          });
          reload();
        }, "Reminder times saved. They apply to new and moved bookings.");
      }}
    >
      <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
        <legend style={{ fontWeight: 700, marginBottom: 6 }}>Email a reminder</legend>
        {REMINDER_CHOICES.map((c) => (
          <Checkbox
            key={c.minutes}
            label={c.label}
            checked={picked.includes(c.minutes)}
            disabled={!picked.includes(c.minutes) && picked.length >= 4}
            onChange={(e) =>
              setPicked(
                e.target.checked
                  ? [...picked, c.minutes].sort((a, b) => b - a)
                  : picked.filter((m) => m !== c.minutes),
              )
            }
          />
        ))}
        <span className="pb-hint pb-muted">
          Up to four. Each reminder has links to change or cancel.
        </span>
      </fieldset>
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy}>
          Save reminder times
        </button>
      </div>
    </form>
  );
}

function Embed({ setup }: { setup: BookingSetup }) {
  const ws = useWs();
  const apiUrl = process.env.NEXT_PUBLIC_API_URL ?? "https://API_HOST";
  const one = setup.services.find((s) => s.status === "active" && s.isPublic);
  const code = `<div data-pb-booking data-org="${ws.slug}"></div>\n<script src="${apiUrl}/widgets/booking.js" async></script>`;
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        Paste this into your website where the booking calendar should appear. It uses your brand
        colors and fonts.
      </p>
      <TextArea
        label="Booking calendar embed code"
        readOnly
        value={code}
        rows={3}
        onFocus={(e) => e.currentTarget.select()}
      />
      {one && (
        <p className="pb-muted" style={{ margin: 0 }}>
          To show one service only, add <code>data-service=&quot;{one.slug}&quot;</code> to the
          first line.
        </p>
      )}
    </div>
  );
}

function CalendarNotice() {
  const q = useSearchParams().get("calendar");
  const m = q ? CALENDAR_MESSAGES[q] : null;
  return m ? <Alert kind={m.kind}>{m.text}</Alert> : null;
}

function Booking() {
  const ws = useWs();
  const { data, error, reload } = useApi<BookingSetup>(`/api/ws/${ws.slug}/booking`);
  const [who, setWho] = useState<string | null>(null);
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!data) return <p role="status">Loading booking setup…</p>;
  const me = data.people.find((p) => p.id === data.me);
  const visible = data.manage ? data.people : me ? [me] : [];
  const person = visible.find((p) => p.id === (who ?? data.me)) ?? visible[0];
  const r = () => void reload();
  return (
    <div className="pb-stack">
      <PageHead title="Booking page">What people can book, and when you&apos;re open.</PageHead>
      <Suspense>
        <CalendarNotice />
      </Suspense>
      <p className="pb-muted" style={{ margin: 0 }}>
        Times are in {zoneName(data.timezone)}.
      </p>
      {person ? (
        <>
          {data.manage && visible.length > 1 && (
            <Select
              label="Whose hours and calendar"
              value={person.id}
              onChange={(e) => setWho(e.target.value)}
            >
              {visible.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.id === data.me ? `${p.name} (you)` : p.name}
                </option>
              ))}
            </Select>
          )}
          <section className="pb-card d-teal" aria-labelledby="cal-h">
            <h2 id="cal-h">
              {person.id === data.me ? "Your calendar" : `${person.name}'s calendar`}
            </h2>
            <CalendarPanel setup={data} person={person} reload={r} />
          </section>
          <section className="pb-card" aria-labelledby="hours-h">
            <h2 id="hours-h">
              {person.id === data.me ? "Your bookable hours" : `${person.name}'s bookable hours`}
            </h2>
            <HoursEditor
              key={person.id + JSON.stringify(person.hours)}
              person={person}
              reload={r}
            />
          </section>
        </>
      ) : (
        <Alert kind="info">Only owners, managers and staff take bookings.</Alert>
      )}
      <section className="pb-card" aria-labelledby="off-h">
        <h2 id="off-h">Days off</h2>
        <DaysOff setup={data} reload={r} />
      </section>
      {data.manage && (
        <>
          <section className="pb-card" aria-labelledby="svc-h">
            <h2 id="svc-h">Services</h2>
            <Services setup={data} reload={r} />
          </section>
          <section className="pb-card" aria-labelledby="rem-h">
            <h2 id="rem-h">Reminders</h2>
            <Reminders setup={data} reload={r} />
          </section>
          <section className="pb-card" aria-labelledby="emb-h">
            <h2 id="emb-h">Put booking on your website</h2>
            <Embed setup={data} />
          </section>
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Booking />
    </WorkspacePage>
  );
}
