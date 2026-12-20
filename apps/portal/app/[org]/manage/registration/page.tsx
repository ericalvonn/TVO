"use client";

import { use, useEffect, useState } from "react";
import { PortalError, call } from "@/lib/portal";
import { CalendarLinks, PublicPage, tokenFromHash } from "@/lib/public";

interface Reg {
  status: "confirmed" | "waitlisted" | "cancelled";
  paymentStatus: string;
  canChange: boolean;
  when: string;
  event: { title: string; location: string; priceCents: number | null };
  participants: { id: string; firstName: string; lastName: string; status: string }[];
}
type Links = { google: string; outlook: string; ics: string };

const STATUS: Record<string, string> = {
  confirmed: "Registered",
  waitlisted: "On the waitlist",
  cancelled: "Cancelled",
};

function Manage() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [r, setR] = useState<Reg | null>(null);
  const [links, setLinks] = useState<Links | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = tokenFromHash();
    setToken(t);
    if (!t) return;
    call<{ registration: Reg; links: Links | null }>("/api/public/registrations/lookup", {
      token: t,
    }).then(
      (x) => {
        setR(x.registration);
        setLinks(x.links);
      },
      (e) =>
        setError(
          e instanceof PortalError && e.status === 404
            ? "This link isn't valid anymore. Check your most recent email from us."
            : "We couldn't load your registration. Please try again.",
        ),
    );
  }, []);

  const cancel = async (participantId?: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const x = await call<{ registration: Reg }>("/api/public/registrations/cancel", {
        token,
        participantId,
      });
      setR(x.registration);
      if (x.registration.status === "cancelled") setLinks(null);
      setDone(
        x.registration.status === "cancelled"
          ? "Your registration is cancelled. We've emailed you a note."
          : "Done. The rest of your registration stays as it is.",
      );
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
        Open the link from your registration email to manage your registration.
      </div>
    );
  const active = r?.participants.filter((p) => p.status !== "cancelled") ?? [];
  return (
    <div className="pb-stack">
      <h1>Your registration</h1>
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
      {!r && !error && <p role="status">Loading your registration…</p>}
      {r && (
        <>
          <section className="pb-card" aria-label="Registration details">
            <h2 style={{ marginTop: 0 }}>{r.event.title}</h2>
            <p style={{ margin: 0, fontWeight: 700 }}>{r.when}</p>
            {r.event.location && <p style={{ margin: 0 }}>{r.event.location}</p>}
            <p style={{ margin: "8px 0 0" }}>
              <span className={`pb-badge${r.status === "confirmed" ? "" : " pb-badge--warn"}`}>
                {STATUS[r.status]}
              </span>
              {r.paymentStatus === "due" && (
                <>
                  {" "}
                  <span className="pb-badge pb-badge--warn">Fee due</span>
                </>
              )}
            </p>
            {active.length > 0 && (
              <ul className="pb-list" style={{ marginTop: 8 }} aria-label="Who is registered">
                {active.map((p) => (
                  <li key={p.id} className="pb-row" style={{ justifyContent: "space-between" }}>
                    <span>{`${p.firstName} ${p.lastName}`.trim()}</span>
                    {r.canChange && active.length > 1 && (
                      <button
                        type="button"
                        className="pb-button pb-button--quiet"
                        disabled={busy}
                        onClick={() => void cancel(p.id)}
                      >
                        Cancel for {p.firstName} only
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </section>
          {links && <CalendarLinks links={links} file="event.ics" />}
          {r.canChange && r.status !== "cancelled" && (
            <div>
              <button
                type="button"
                className="pb-button pb-button--danger"
                disabled={busy}
                onClick={() => void cancel()}
              >
                {r.status === "waitlisted"
                  ? "Leave the waitlist"
                  : active.length > 1
                    ? "Cancel for everyone"
                    : "Cancel registration"}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  return <PublicPage slug={slug}>{() => <Manage />}</PublicPage>;
}
