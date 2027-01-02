"use client";

import Link from "next/link";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, EmptyState, Field, Messages, useAction, useApi, PageHead } from "@/components/ui";
import { BookForContact, SlotPicker } from "@/components/Booking";
import { api } from "@/lib/api";
import {
  STATUS_LABELS,
  dayHeading,
  groupByDay,
  isoDay,
  timeOf,
  type Appointment,
  type BookingSetup,
} from "@/lib/scheduling";

type View = "upcoming" | "past";

function AppointmentRow({ a, tz, reload }: { a: Appointment; tz: string; reload: () => void }) {
  const ws = useWs();
  const act = useAction();
  const [mode, setMode] = useState<null | "cancel" | "move">(null);
  const [reason, setReason] = useState("");
  const [newTime, setNewTime] = useState<string | null>(null);
  const canChange = a.status === "booked" && !a.past && (ws.manage || a.staff.isMe);
  const canOutcome = a.status === "booked" && a.past && (ws.manage || a.staff.isMe);
  const outcome = (status: "completed" | "no_show") =>
    act.run(
      async () => {
        await api(`/api/ws/${ws.slug}/appointments/${a.id}/outcome`, { body: { status } });
        reload();
      },
      status === "completed" ? "Marked as completed." : "Marked as a no-show.",
    );
  return (
    <li>
      <div className="pb-row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div>
          <p style={{ margin: 0, fontWeight: 700 }}>
            {timeOf(a.startsAt, tz)} – {timeOf(a.endsAt, tz)} · {a.service.name}
          </p>
          <p style={{ margin: 0 }}>
            {a.contact ? (
              <Link href={`${ws.base}/contacts/${a.contact.id}`}>{a.contact.name}</Link>
            ) : (
              "Someone you can't see"
            )}
            {" · "}
            {a.where}
            {ws.manage && ` · with ${a.staff.isMe ? "you" : a.staff.name}`}
          </p>
          {a.notes && (
            <p className="pb-muted" style={{ margin: 0 }}>
              Their note: {a.notes}
            </p>
          )}
          {a.cancelReason && (
            <p className="pb-muted" style={{ margin: 0 }}>
              Reason: {a.cancelReason}
            </p>
          )}
        </div>
        <div className="pb-row" style={{ gap: 6 }}>
          <span className={`pb-badge${a.status === "booked" ? "" : " pb-badge--warn"}`}>
            {STATUS_LABELS[a.status]}
          </span>
          {a.status === "booked" && (
            <span className="pb-badge">{a.onCalendar ? "On calendar" : "Not on a calendar"}</span>
          )}
        </div>
      </div>
      {(canChange || canOutcome) && (
        <div className="pb-row" style={{ gap: 8, marginTop: 8 }}>
          {canChange && (
            <>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                onClick={() => setMode(mode === "move" ? null : "move")}
                aria-expanded={mode === "move"}
              >
                Move to another time
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                onClick={() => setMode(mode === "cancel" ? null : "cancel")}
                aria-expanded={mode === "cancel"}
              >
                Cancel appointment
              </button>
            </>
          )}
          {canOutcome && (
            <>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() => outcome("completed")}
              >
                Mark completed
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                disabled={act.busy}
                onClick={() => outcome("no_show")}
              >
                Mark no-show
              </button>
            </>
          )}
        </div>
      )}
      {mode === "cancel" && (
        <form
          className="pb-stack pb-card pb-card--cream"
          style={{ marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            void act.run(async () => {
              await api(`/api/ws/${ws.slug}/appointments/${a.id}/cancel`, { body: { reason } });
              setMode(null);
              reload();
            }, "Cancelled. We emailed them and freed the time.");
          }}
        >
          <Field
            label="Reason (optional)"
            hint="They see this in the cancellation email."
            value={reason}
            onChange={(e) => setReason(e.target.value)}
          />
          <div>
            <button type="submit" className="pb-button pb-button--danger" disabled={act.busy}>
              Cancel and tell them
            </button>
          </div>
        </form>
      )}
      {mode === "move" && (
        <form
          className="pb-stack pb-card pb-card--cream"
          style={{ marginTop: 8 }}
          onSubmit={(e) => {
            e.preventDefault();
            if (!newTime) return act.setError("Pick a new time first.");
            void act.run(async () => {
              await api(`/api/ws/${ws.slug}/appointments/${a.id}/reschedule`, {
                body: { startsAt: newTime },
              });
              setMode(null);
              reload();
            }, "Moved. We emailed them the new time.");
          }}
        >
          <SlotPicker service={a.service.slug} tz={tz} picked={newTime} onPick={setNewTime} />
          <div>
            <button
              type="submit"
              className="pb-button pb-button--accent"
              disabled={act.busy || !newTime}
            >
              {newTime
                ? `Move to ${dayHeading(newTime, tz)}, ${timeOf(newTime, tz)}`
                : "Move appointment"}
            </button>
          </div>
        </form>
      )}
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

function Appointments() {
  const ws = useWs();
  const [view, setView] = useState<View>("upcoming");
  const [booking, setBooking] = useState(false);
  const tz = ws.info.org.timezone;
  const range =
    view === "upcoming"
      ? `from=${isoDay(tz)}&to=${isoDay(tz, 90)}`
      : `from=${isoDay(tz, -90)}&to=${isoDay(tz)}`;
  const list = useApi<{ timezone: string; appointments: Appointment[] }>(
    `/api/ws/${ws.slug}/appointments?${range}`,
  );
  const setup = useApi<BookingSetup>(ws.role === "volunteer" ? null : `/api/ws/${ws.slug}/booking`);
  const rows = (list.data?.appointments ?? []).filter((a) =>
    view === "upcoming" ? !a.past : a.past,
  );
  if (view === "past") rows.reverse();
  const days = groupByDay(rows, tz);
  const needsOutcome = (list.data?.appointments ?? []).filter(
    (a) => a.past && a.status === "booked",
  ).length;
  return (
    <div className="pb-stack">
      <PageHead
        title="Appointments"
        actions={
          <>
            <Link className="pb-button pb-button--quiet" href={`${ws.base}/calendar`}>
              See the calendar
            </Link>
            {setup.data && (
              <button
                type="button"
                className="pb-button pb-button--accent"
                aria-expanded={booking}
                onClick={() => setBooking(!booking)}
              >
                {booking ? "Close booking form" : `Book for a ${ws.labels.contact.toLowerCase()}`}
              </button>
            )}
          </>
        }
      >
        Who&apos;s coming, and how each one went.
      </PageHead>
      {booking && setup.data && (
        <section className="pb-card" aria-label="Book an appointment">
          <h2>Book an appointment</h2>
          <BookForContact setup={setup.data} onBooked={() => void list.reload()} />
        </section>
      )}
      <div className="pb-row" role="group" aria-label="Which appointments">
        {(["upcoming", "past"] as View[]).map((v) => (
          <button
            key={v}
            type="button"
            className="pb-button pb-button--quiet"
            aria-pressed={view === v}
            style={view === v ? { background: "var(--pb-cream)" } : undefined}
            onClick={() => setView(v)}
          >
            {v === "upcoming" ? "Coming up" : "Past 90 days"}
          </button>
        ))}
      </div>
      {view === "upcoming" && needsOutcome > 0 && (
        <Alert kind="info">
          {needsOutcome} past {needsOutcome === 1 ? "appointment needs" : "appointments need"} an
          outcome. Open Past 90 days to mark them completed or no-show.
        </Alert>
      )}
      {list.error && <Alert kind="error">{list.error.message}</Alert>}
      {list.data && !rows.length && (
        <EmptyState title={view === "upcoming" ? "Nothing booked yet" : "No past appointments"}>
          {view === "upcoming"
            ? "When someone books, it shows here and on the connected calendar."
            : undefined}
        </EmptyState>
      )}
      {[...days.entries()].map(([day, items]) => (
        <section key={day} className="pb-card" aria-labelledby={`d-${day}`}>
          <h2 id={`d-${day}`} style={{ fontSize: "1.2rem" }}>
            {dayHeading(items[0]!.startsAt, tz)}
          </h2>
          <ul className="pb-list">
            {items.map((a) => (
              <AppointmentRow key={a.id} a={a} tz={tz} reload={() => void list.reload()} />
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Appointments />
    </WorkspacePage>
  );
}
