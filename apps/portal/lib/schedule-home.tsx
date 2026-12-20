"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { PortalError, call } from "./portal";
import { SlotChooser } from "./slots";

interface MyAppt {
  id: string;
  startsAt: string;
  timezone: string;
  when: string;
  status: "booked" | "cancelled" | "completed" | "no_show";
  where: string;
  service: { name: string; slug: string };
  upcoming: boolean;
  canReschedule: boolean;
}
interface MyReg {
  id: string;
  status: "confirmed" | "waitlisted" | "cancelled";
  paymentStatus: string;
  event: { slug: string; title: string; location: string };
  when: string;
  upcoming: boolean;
  participants: { id: string; name: string; status: string; attended: boolean }[];
}

/** Loads a list the plan may not include; a switched-off module just hides the section. */
function useOptional<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [off, setOff] = useState(false);
  const load = useCallback(
    () =>
      call<T>(path).then(setData, (e) => {
        if (e instanceof PortalError && (e.status === 403 || e.status === 404)) setOff(true);
      }),
    [path],
  );
  useEffect(() => {
    void load();
  }, [load]);
  return { data, off, reload: load };
}

function ApptRow({ slug, a, reload }: { slug: string; a: MyAppt; reload: () => void }) {
  const [mode, setMode] = useState<null | "move" | "cancel">(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const run = async (fn: () => Promise<unknown>, ok: string) => {
    setBusy(true);
    setMsg(null);
    try {
      await fn();
      setMode(null);
      setMsg({ kind: "success", text: ok });
      reload();
    } catch (e) {
      setMsg({
        kind: "error",
        text: e instanceof PortalError ? e.message : "Something went wrong. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const label = {
    booked: "Booked",
    cancelled: "Cancelled",
    completed: "Completed",
    no_show: "Missed",
  }[a.status];
  return (
    <li>
      <p style={{ margin: 0 }}>
        <strong>{a.service.name}</strong>{" "}
        <span className={`pb-badge${a.status === "booked" ? "" : " pb-badge--warn"}`}>{label}</span>
      </p>
      <p className="pb-muted" style={{ margin: "4px 0 0" }}>
        {a.when}
        {a.where && ` · ${a.where}`}
      </p>
      {a.upcoming && (
        <div className="pb-row" style={{ marginTop: 8 }}>
          {a.canReschedule && (
            <button
              type="button"
              className="pb-button pb-button--quiet"
              aria-expanded={mode === "move"}
              onClick={() => setMode(mode === "move" ? null : "move")}
            >
              Pick a new time for {a.service.name}
            </button>
          )}
          <button
            type="button"
            className="pb-button pb-button--quiet"
            aria-expanded={mode === "cancel"}
            onClick={() => setMode(mode === "cancel" ? null : "cancel")}
          >
            Cancel {a.service.name}
          </button>
        </div>
      )}
      {mode === "move" && (
        <div className="pb-card" style={{ marginTop: 8 }}>
          <SlotChooser
            slug={slug}
            service={a.service.slug}
            timezone={a.timezone}
            busy={busy}
            actionLabel="Move it"
            onChoose={(startsAt) =>
              void run(
                () => call(`/api/portal/${slug}/appointments/${a.id}/reschedule`, { startsAt }),
                "Moved. We've emailed the new time.",
              )
            }
          />
        </div>
      )}
      {mode === "cancel" && (
        <div className="pb-card pb-row" style={{ marginTop: 8 }}>
          <span>Cancel this appointment?</span>
          <button
            type="button"
            className="pb-button pb-button--danger"
            disabled={busy}
            onClick={() =>
              void run(
                () => call(`/api/portal/${slug}/appointments/${a.id}/cancel`, {}),
                "Cancelled. We've emailed you a note.",
              )
            }
          >
            Yes, cancel it
          </button>
        </div>
      )}
      {msg && (
        <div
          className={`pb-alert pb-alert--${msg.kind}`}
          role={msg.kind === "error" ? "alert" : "status"}
          style={{ marginTop: 8 }}
        >
          {msg.text}
        </div>
      )}
    </li>
  );
}

export function MyAppointments({ slug }: { slug: string }) {
  const { data, off, reload } = useOptional<{ appointments: MyAppt[] }>(
    `/api/portal/${slug}/appointments`,
  );
  if (off || !data) return null;
  const upcoming = data.appointments.filter((a) => a.upcoming).reverse();
  const past = data.appointments.filter((a) => !a.upcoming).slice(0, 5);
  return (
    <section aria-labelledby="h-appts" className="pb-card" style={{ marginTop: 24 }}>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="h-appts" style={{ margin: 0 }}>
          Your appointments
        </h2>
        <Link className="pb-button pb-button--accent" href={`/${slug}/book`}>
          Book a time
        </Link>
      </div>
      {upcoming.length ? (
        <ul className="pb-list">
          {upcoming.map((a) => (
            <ApptRow key={a.id} slug={slug} a={a} reload={() => void reload()} />
          ))}
        </ul>
      ) : (
        <p>Nothing booked right now.</p>
      )}
      {past.length > 0 && (
        <details>
          <summary
            style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer" }}
          >
            Earlier appointments
          </summary>
          <ul className="pb-list">
            {past.map((a) => (
              <ApptRow key={a.id} slug={slug} a={a} reload={() => void reload()} />
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

export function MyRegistrations({ slug }: { slug: string }) {
  const { data, off, reload } = useOptional<{ registrations: MyReg[] }>(
    `/api/portal/${slug}/registrations`,
  );
  const [msg, setMsg] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  if (off || !data) return null;
  const upcoming = data.registrations
    .filter((r) => r.upcoming && r.status !== "cancelled")
    .reverse();
  const past = data.registrations.filter((r) => !r.upcoming).slice(0, 5);
  const cancel = async (r: MyReg) => {
    setBusy(true);
    setMsg(null);
    try {
      await call(`/api/portal/${slug}/registrations/${r.id}/cancel`, {});
      setMsg({ kind: "success", text: `Cancelled ${r.event.title}. We've emailed you a note.` });
      await reload();
    } catch (e) {
      setMsg({
        kind: "error",
        text: e instanceof PortalError ? e.message : "Something went wrong. Please try again.",
      });
    } finally {
      setBusy(false);
    }
  };
  const status = (r: MyReg) =>
    ({ confirmed: "Registered", waitlisted: "On the waitlist", cancelled: "Cancelled" })[r.status];
  return (
    <section aria-labelledby="h-regs" className="pb-card" style={{ marginTop: 24 }}>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <h2 id="h-regs" style={{ margin: 0 }}>
          Your event registrations
        </h2>
        <Link className="pb-button" href={`/${slug}/events`}>
          See events
        </Link>
      </div>
      {msg && (
        <div
          className={`pb-alert pb-alert--${msg.kind}`}
          role={msg.kind === "error" ? "alert" : "status"}
        >
          {msg.text}
        </div>
      )}
      {upcoming.length ? (
        <ul className="pb-list">
          {upcoming.map((r) => (
            <li key={r.id}>
              <p style={{ margin: 0 }}>
                <strong>{r.event.title}</strong>{" "}
                <span className={`pb-badge${r.status === "confirmed" ? "" : " pb-badge--warn"}`}>
                  {status(r)}
                </span>
                {r.paymentStatus === "due" && (
                  <>
                    {" "}
                    <span className="pb-badge pb-badge--warn">Fee due</span>
                  </>
                )}
              </p>
              <p className="pb-muted" style={{ margin: "4px 0 0" }}>
                {r.when} ·{" "}
                {r.participants
                  .filter((p) => p.status !== "cancelled")
                  .map((p) => p.name)
                  .join(", ")}
              </p>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                style={{ marginTop: 8 }}
                disabled={busy}
                onClick={() => void cancel(r)}
              >
                {r.status === "waitlisted"
                  ? `Leave the waitlist for ${r.event.title}`
                  : `Cancel ${r.event.title}`}
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p>No upcoming registrations.</p>
      )}
      {past.length > 0 && (
        <details>
          <summary
            style={{ minHeight: 44, display: "flex", alignItems: "center", cursor: "pointer" }}
          >
            Past events
          </summary>
          <ul className="pb-list">
            {past.map((r) => (
              <li key={r.id}>
                <strong>{r.event.title}</strong> · {r.when}
                <ul style={{ margin: "4px 0 0" }}>
                  {r.participants.map((p) => (
                    <li key={p.id}>
                      {p.name}:{" "}
                      {p.attended
                        ? "Attended"
                        : p.status === "cancelled"
                          ? "Cancelled"
                          : "Didn't check in"}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}
