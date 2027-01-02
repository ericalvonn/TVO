"use client";

import Link from "next/link";
import { useRef, useState } from "react";
import { api } from "@/lib/api";
import {
  addDays,
  monthGrid,
  monthStart,
  sayDay,
  sayTimes,
  type CalendarFeed,
  type CalendarItem,
} from "@/lib/calendar";
import { isoDay, type BookingSetup } from "@/lib/scheduling";
import { BookForContact } from "./Booking";
import {
  Alert,
  Field,
  Messages,
  PageHead,
  Select,
  TextArea,
  Toggle,
  useAction,
  useApi,
} from "./ui";
import { useWs } from "./Workspace";

/** One thing on the calendar, with its day on the left. */
export function CalendarLine({ i }: { i: CalendarItem }) {
  const ws = useWs();
  return (
    <div className="pb-row" style={{ flexWrap: "nowrap", gap: 14 }}>
      <span className={`d-when d-k-${i.kind}`} aria-hidden="true">
        {sayDay(i.date, { month: "short" })}
        <strong>{sayDay(i.date, { day: "numeric" })}</strong>
      </span>
      <div style={{ minWidth: 0 }}>
        <strong>{i.href ? <Link href={`${ws.base}/${i.href}`}>{i.title}</Link> : i.title}</strong>
        <div className="pb-muted">
          <span className="pb-sr">{sayDay(i.date, { dateStyle: "long" })}. </span>
          {[sayTimes(i), i.detail].filter(Boolean).join(", ")}
        </div>
      </div>
    </div>
  );
}

function EntryForm({
  day,
  entry,
  onSaved,
  onCancel,
}: {
  day: string;
  entry: CalendarItem | null;
  onSaved: (day: string, message: string) => void;
  onCancel: (() => void) | null;
}) {
  const ws = useWs();
  const act = useAction();
  const [f, setF] = useState({
    title: entry?.title ?? "",
    kind: entry?.kind === "bill" ? "bill" : "other",
    date: entry?.date ?? day,
    start: entry?.start ?? "",
    end: entry?.end ?? "",
    note: entry?.detail ?? "",
  });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) =>
    setF((v) => ({ ...v, [k]: e.target.value }));
  const path = `/api/orgs/${ws.slug}/calendar`;
  return (
    <form
      className="pb-stack"
      aria-label={entry ? `Change ${entry.title}` : "Add to the calendar"}
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(entry ? `${path}/${entry.id}` : path, {
            method: entry ? "PUT" : "POST",
            body: { ...f, start: f.start || null, end: f.end || null },
          });
          onSaved(f.date, entry ? "Saved." : "Added to your calendar.");
          if (!entry) setF((v) => ({ ...v, title: "", start: "", end: "", note: "" }));
        });
      }}
    >
      <Field label="What is it?" required maxLength={160} value={f.title} onChange={set("title")} />
      <Select label="Kind" value={f.kind} onChange={set("kind")}>
        <option value="other">Anything else</option>
        <option value="bill">A bill or tax</option>
      </Select>
      <Field label="Date" type="date" required value={f.date} onChange={set("date")} />
      <div className="pb-row" style={{ flexWrap: "nowrap" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Field label="Starts" type="time" value={f.start} onChange={set("start")} />
        </div>
        <div style={{ flex: 1, minWidth: 0 }}>
          <Field label="Ends" type="time" value={f.end} onChange={set("end")} />
        </div>
      </div>
      <TextArea
        label="Note (optional)"
        rows={2}
        maxLength={500}
        value={f.note}
        onChange={set("note")}
      />
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button" disabled={act.busy || !f.title.trim()}>
          {entry ? "Save changes" : "Add it"}
        </button>
        {onCancel && (
          <button type="button" className="pb-button pb-button--quiet" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </form>
  );
}

const KEY: [CalendarItem["kind"], string][] = [
  ["appointment", "Appointments"],
  ["event", "Events"],
  ["due", "Due"],
  ["bill", "Bills and taxes"],
  ["other", "Everything else"],
];

export function CalendarPage() {
  const ws = useWs();
  const tz = ws.info.org.timezone;
  const today = isoDay(tz);
  const [month, setMonth] = useState(monthStart(today));
  const [day, setDay] = useState(today);
  const [adding, setAdding] = useState<"entry" | "appointment">("entry");
  const [editing, setEditing] = useState<CalendarItem | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const act = useAction();
  const dayRef = useRef<HTMLHeadingElement>(null);
  const grid = monthGrid(month);
  const has = (m: string) => ws.info.entitlements.modules.includes(m);
  const feed = useApi<CalendarFeed>(
    `/api/orgs/${ws.slug}/calendar?from=${grid[0]}&to=${grid.at(-1)}`,
  );
  const next = useApi<CalendarFeed>(
    `/api/orgs/${ws.slug}/calendar?from=${today}&to=${addDays(today, 60)}`,
  );
  const setup = useApi<BookingSetup>(has("booking") ? `/api/ws/${ws.slug}/booking` : null);
  const items = feed.data?.items ?? [];
  const on = (d: string) => items.filter((i) => i.date === d);
  const chosen = on(day);
  const labels = new Map<string, string>([...KEY, ["due", `${ws.labels.items} due`]]);
  const reload = () => void Promise.all([feed.reload(), next.reload()]);
  const go = (first: string, d: string) => {
    setMonth(first);
    setDay(d);
    setEditing(null);
    setSaid(null);
  };
  const pick = (d: string) => {
    setDay(d);
    setEditing(null);
    setSaid(null);
    // On a phone the day's list is below the month: bring it up.
    if (window.matchMedia("(max-width: 1179px)").matches)
      requestAnimationFrame(() => {
        dayRef.current?.focus({ preventScroll: true });
        dayRef.current?.scrollIntoView({ block: "start" });
      });
  };
  const say = (d: string) => sayDay(d, { weekday: "long", month: "long", day: "numeric" });

  return (
    <>
      <PageHead
        title="Calendar"
        actions={
          has("booking") && (
            <Link className="pb-button pb-button--quiet" href={`${ws.base}/appointments`}>
              All appointments
            </Link>
          )
        }
      >
        Appointments, events, {ws.labels.items.toLowerCase()} and bills, all in one place.
      </PageHead>
      {feed.error && <Alert kind="error">{feed.error.message}</Alert>}
      <div className="d-cal">
        <div className="pb-stack">
          <section className="pb-card pb-stack" aria-labelledby="month-h">
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <h2 id="month-h" aria-live="polite" style={{ margin: 0, fontSize: "2rem" }}>
                {sayDay(month, { month: "long", year: "numeric" })}
              </h2>
              <div className="pb-row" style={{ gap: 8 }}>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => go(monthStart(month, -1), monthStart(month, -1))}
                >
                  ‹ Previous
                </button>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => go(monthStart(today), today)}
                >
                  Today
                </button>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => go(monthStart(month, 1), monthStart(month, 1))}
                >
                  Next ›
                </button>
              </div>
            </div>
            <div className="d-month">
              {["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"].map((n) => (
                <span key={n} aria-hidden="true">
                  {n}
                </span>
              ))}
              {grid.map((d) => {
                const list = on(d);
                return (
                  <button
                    key={d}
                    type="button"
                    className="d-day"
                    data-out={d.slice(0, 7) !== month.slice(0, 7)}
                    data-today={d === today}
                    aria-pressed={d === day}
                    onClick={() => pick(d)}
                  >
                    <b>
                      <span className="pb-sr">
                        {sayDay(d, { weekday: "long", month: "long" })}{" "}
                      </span>
                      {Number(d.slice(8))}
                    </b>
                    <span className="pb-sr">
                      {d === today ? "Today. " : ""}
                      {list.length ? "" : "Nothing on the calendar."}
                    </span>
                    {list.slice(0, list.length > 3 ? 2 : 3).map((i) => (
                      <span key={i.kind + i.id} className={`d-chip d-k-${i.kind}`}>
                        {i.title}
                      </span>
                    ))}
                    {list.length > 3 && (
                      <span className="d-chip-more">and {list.length - 2} more</span>
                    )}
                  </button>
                );
              })}
            </div>
            <ul className="d-key" aria-label="What the colors mean">
              {KEY.filter(
                ([k]) =>
                  (k !== "appointment" || has("booking")) && (k !== "event" || has("events")),
              ).map(([k]) => (
                <li key={k}>
                  <span className={`d-swatch d-k-${k}`} />
                  {labels.get(k)}
                </li>
              ))}
            </ul>
          </section>
          <section className="pb-card" aria-labelledby="next-h">
            <h2 id="next-h">Coming up</h2>
            {next.data && !next.data.items.length && (
              <p className="pb-muted" style={{ margin: 0 }}>
                Nothing in the next 60 days.
              </p>
            )}
            <ul className="pb-list">
              {next.data?.items.slice(0, 5).map((i) => (
                <li key={i.kind + i.id}>
                  <CalendarLine i={i} />
                </li>
              ))}
            </ul>
          </section>
        </div>
        <div className="pb-stack">
          <section className="pb-card pb-stack d-teal" aria-labelledby="day-h">
            <h2 id="day-h" ref={dayRef} tabIndex={-1} style={{ margin: 0 }}>
              {say(day)}
            </h2>
            {feed.data && !chosen.length && <p style={{ margin: 0 }}>Nothing on this day.</p>}
            {chosen.length > 0 && (
              <ul className="pb-list">
                {chosen.map((i) => (
                  <li key={i.kind + i.id}>
                    <strong>
                      {i.href ? <Link href={`${ws.base}/${i.href}`}>{i.title}</Link> : i.title}
                    </strong>
                    <p className="pb-muted" style={{ margin: 0 }}>
                      {[
                        i.kind === "due" ? "Due" : labels.get(i.kind)!.replace(/s$/, ""),
                        sayTimes(i),
                        i.detail,
                      ]
                        .filter(Boolean)
                        .join(", ")}
                    </p>
                    {i.canEdit && (
                      <div className="pb-row" style={{ gap: 20 }}>
                        <button
                          type="button"
                          className="pb-link-button"
                          aria-label={`Change ${i.title}`}
                          onClick={() => {
                            setAdding("entry");
                            setEditing(i);
                            setSaid(null);
                          }}
                        >
                          Change
                        </button>
                        <button
                          type="button"
                          className="pb-link-button"
                          aria-label={`Remove ${i.title}`}
                          disabled={act.busy}
                          onClick={() =>
                            window.confirm(`Remove “${i.title}” from the calendar?`) &&
                            void act.run(async () => {
                              await api(`/api/orgs/${ws.slug}/calendar/${i.id}`, {
                                method: "DELETE",
                              });
                              setEditing(null);
                              setSaid("Removed.");
                              reload();
                            })
                          }
                        >
                          Remove
                        </button>
                      </div>
                    )}
                  </li>
                ))}
              </ul>
            )}
            <Messages error={act.error} done={null} />
          </section>
          {feed.data?.canAdd && (
            <section className="pb-card pb-stack" aria-labelledby="add-h">
              <h2 id="add-h" style={{ margin: 0 }}>
                {editing ? "Change it" : "Add something"}
              </h2>
              {!editing && setup.data && (
                <Toggle
                  label="What to add"
                  value={adding}
                  options={[
                    ["entry", "A note or bill"],
                    ["appointment", "An appointment"],
                  ]}
                  onChange={(v) => {
                    setAdding(v);
                    setSaid(null);
                  }}
                />
              )}
              <Messages error={null} done={said} />
              {adding === "appointment" && setup.data && !editing ? (
                <BookForContact key={day} setup={setup.data} on={day} onBooked={reload} />
              ) : (
                <EntryForm
                  key={editing?.id ?? day}
                  day={day}
                  entry={editing}
                  onCancel={editing ? () => setEditing(null) : null}
                  onSaved={(d, message) => {
                    setEditing(null);
                    setMonth(monthStart(d));
                    setDay(d);
                    setSaid(message);
                    reload();
                  }}
                />
              )}
            </section>
          )}
        </div>
      </div>
    </>
  );
}
