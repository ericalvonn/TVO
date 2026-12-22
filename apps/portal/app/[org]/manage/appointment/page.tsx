"use client";

import { use, useEffect, useState } from "react";
import { PortalError, call } from "@/lib/portal";
import { CalendarLinks, PublicPage, tokenFromHash } from "@/lib/public";
import { SlotChooser } from "@/lib/slots";

interface Appt {
  status: "booked" | "cancelled" | "completed" | "no_show";
  startsAt: string;
  when: string;
  where: string;
  timezone: string;
  canChange: boolean;
  service: { slug: string; name: string };
  firstName: string;
}
type Links = { google: string; outlook: string; ics: string };

function Manage({ slug }: { slug: string }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [a, setA] = useState<Appt | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [mode, setMode] = useState<null | "move" | "cancel">(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = tokenFromHash();
    setToken(t);
    if (!t) return;
    call<{ appointment: Appt; links: Links }>("/api/public/appointments/lookup", { token: t }).then(
      (r) => {
        setA(r.appointment);
        setLinks(r.links);
      },
      (e) =>
        setError(
          e instanceof PortalError && e.status === 404
            ? "This link isn't valid anymore. Check your most recent email from us."
            : "We couldn't load your appointment. Please try again.",
        ),
    );
  }, []);

  const act = async (fn: () => Promise<void>, msg: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      await fn();
      setDone(msg);
      setMode(null);
    } catch (e) {
      setError(e instanceof PortalError ? e.message : "Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  if (token === undefined) return <p role="status">Loading…</p>;
  if (!token)
    return (
      <div className="pb-alert pb-alert--info" role="status">
        Open the change-or-cancel link from your confirmation email to manage your appointment.
      </div>
    );
  return (
    <div className="pb-stack">
      <h1>Your appointment</h1>
      {error && (
        <div className="pb-alert pb-alert--error" role="alert">
          {error}
        </div>
      )}
      {done && (
        <div className="pb-alert pb-alert--success" role="status">
          {done}
        </div>
      )}
      {!a && !error && <p role="status">Loading your appointment…</p>}
      {a && (
        <>
          <section className="pb-card" aria-label="Appointment details">
            <h2 style={{ marginTop: 0 }}>{a.service.name}</h2>
            <p style={{ margin: 0, fontWeight: 700 }}>{a.when}</p>
            {a.where && <p style={{ margin: 0 }}>{a.where}</p>}
            {a.status !== "booked" && (
              <p style={{ margin: "8px 0 0" }}>
                <span className="pb-badge pb-badge--warn">
                  {a.status === "cancelled"
                    ? "Cancelled"
                    : a.status === "completed"
                      ? "Completed"
                      : "Missed"}
                </span>
              </p>
            )}
          </section>
          {a.status === "booked" && links && <CalendarLinks links={links} file="appointment.ics" />}
          {a.canChange ? (
            <div className="pb-row">
              <button
                type="button"
                className="pb-button pb-button--accent"
                aria-expanded={mode === "move"}
                onClick={() => setMode(mode === "move" ? null : "move")}
              >
                Pick a new time
              </button>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                aria-expanded={mode === "cancel"}
                onClick={() => setMode(mode === "cancel" ? null : "cancel")}
              >
                Cancel appointment
              </button>
            </div>
          ) : (
            a.status === "booked" && (
              <p className="pb-muted">
                It's too close to your appointment to change it online. Please contact us directly.
              </p>
            )
          )}
          {mode === "move" && (
            <section className="pb-card" aria-label="Pick a new time">
              <SlotChooser
                slug={slug}
                service={a.service.slug}
                timezone={a.timezone}
                busy={busy}
                actionLabel="Move my appointment"
                onChoose={(startsAt) =>
                  void act(async () => {
                    const r = await call<{ appointment: Appt; links: Links }>(
                      "/api/public/appointments/reschedule",
                      { token, startsAt },
                    );
                    setA(r.appointment);
                    setLinks(r.links);
                  }, "Your appointment is moved. We've emailed the new time.")
                }
              />
            </section>
          )}
          {mode === "cancel" && (
            <form
              className="pb-card pb-stack"
              onSubmit={(e) => {
                e.preventDefault();
                void act(async () => {
                  const r = await call<{ appointment: Appt }>("/api/public/appointments/cancel", {
                    token,
                    reason,
                  });
                  setA(r.appointment);
                }, "Your appointment is cancelled. We've emailed you a note.");
              }}
            >
              <div className="pb-field">
                <label htmlFor="reason">Want to tell us why? (optional)</label>
                <input
                  id="reason"
                  className="pb-input"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                />
              </div>
              <div>
                <button type="submit" className="pb-button pb-button--danger" disabled={busy}>
                  Yes, cancel it
                </button>
              </div>
            </form>
          )}
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  return <PublicPage slug={slug}>{() => <Manage slug={slug} />}</PublicPage>;
}
