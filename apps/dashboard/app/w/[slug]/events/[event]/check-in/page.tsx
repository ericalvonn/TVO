"use client";

import Link from "next/link";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, Field, timeOfDay, useApi } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import type { Roster, RosterPerson } from "@/lib/scheduling";

/** Big, touch-friendly rows for a tablet at the door. */
function Person({
  p,
  tz,
  onChange,
}: {
  p: RosterPerson;
  tz: string;
  onChange: (p: RosterPerson) => void;
}) {
  const ws = useWs();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const name = `${p.firstName} ${p.lastName}`.trim();
  const here = Boolean(p.checkedInAt);
  const toggle = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ checkedInAt: string | null }>(
        `/api/ws/${ws.slug}/participants/${p.id}/check-in`,
        {
          body: { checkedIn: !here },
        },
      );
      onChange({ ...p, checkedInAt: r.checkedInAt });
    } catch (e) {
      setError(
        e instanceof ApiFailure
          ? e.message
          : "We couldn't save that. Check the connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <li
      style={{
        display: "flex",
        flexWrap: "wrap",
        gap: 12,
        alignItems: "center",
        justifyContent: "space-between",
        padding: "16px 0",
        background: here ? "var(--pb-cream)" : undefined,
      }}
    >
      <div style={{ minWidth: 0, flex: "1 1 240px", paddingInline: 8 }}>
        <p style={{ margin: 0, fontSize: "1.35rem", fontWeight: 700 }}>{name}</p>
        <p className="pb-muted" style={{ margin: 0 }}>
          {p.ageOrGrade && `Age or grade ${p.ageOrGrade} · `}
          {p.isMinor && p.pickupName
            ? `Pickup: ${p.pickupName}${p.pickupPhone ? `, ${p.pickupPhone}` : ""}`
            : `Registered by ${p.registrant}`}
        </p>
        {p.medicalNotes && (
          <p style={{ margin: "4px 0 0", fontWeight: 600 }}>
            <span className="pb-badge pb-badge--sensitive">Medical</span> {p.medicalNotes}
          </p>
        )}
        {here && (
          <p style={{ margin: "4px 0 0" }} role="status">
            Checked in at {timeOfDay(p.checkedInAt!, tz)}
          </p>
        )}
        {error && <Alert kind="error">{error}</Alert>}
      </div>
      <button
        type="button"
        className={`pb-button${here ? " pb-button--quiet" : " pb-button--accent"}`}
        style={{ minHeight: 56, minWidth: 180, fontSize: "1.1rem" }}
        aria-pressed={here}
        disabled={busy}
        onClick={() => void toggle()}
      >
        {busy ? "Saving…" : here ? `Undo check-in for ${p.firstName}` : `Check in ${p.firstName}`}
      </button>
    </li>
  );
}

function CheckIn({ eventSlug }: { eventSlug: string }) {
  const ws = useWs();
  const tz = ws.info.org.timezone;
  const { data, error, setData } = useApi<Roster>(`/api/ws/${ws.slug}/events/${eventSlug}/roster`);
  const [q, setQ] = useState("");
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!data) return <p role="status">Loading the roster…</p>;
  const confirmed = data.participants.filter((p) => p.status === "confirmed");
  const waiting = data.participants.filter((p) => p.status === "waitlisted");
  const needle = q.trim().toLowerCase();
  const shown = confirmed.filter(
    (p) =>
      !needle ||
      `${p.firstName} ${p.lastName} ${p.registrant} ${p.pickupName}`.toLowerCase().includes(needle),
  );
  const here = confirmed.filter((p) => p.checkedInAt).length;
  const update = (p: RosterPerson) =>
    setData({ ...data, participants: data.participants.map((x) => (x.id === p.id ? p : x)) });
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/events/${eventSlug}`}>← {data.event.title}</Link>
      </p>
      <h1 style={{ margin: 0 }}>Check-in</h1>
      <p style={{ margin: 0 }}>{data.when}</p>
      <p style={{ margin: 0, fontSize: "1.2rem" }} aria-live="polite">
        <strong>{here}</strong> of <strong>{confirmed.length}</strong> here
      </p>
      <Field
        label="Find someone"
        hint="Search by name, parent or pickup person."
        type="search"
        value={q}
        onChange={(e) => setQ(e.target.value)}
      />
      {!confirmed.length && <p>No one is registered yet.</p>}
      {confirmed.length > 0 && !shown.length && <p>No one matches &ldquo;{q}&rdquo;.</p>}
      <ul className="pb-list pb-card" aria-label="Registered">
        {shown.map((p) => (
          <Person key={p.id} p={p} tz={tz} onChange={update} />
        ))}
      </ul>
      {waiting.length > 0 && (
        <section className="pb-card pb-card--cream" aria-labelledby="wait-h">
          <h2 id="wait-h" style={{ fontSize: "1.2rem" }}>
            On the waitlist ({waiting.length})
          </h2>
          <p className="pb-muted">
            They aren&apos;t confirmed, so they can&apos;t be checked in. A manager can confirm them
            by freeing a spot.
          </p>
          <ul className="pb-list">
            {waiting.map((p) => (
              <li key={p.id}>{`${p.firstName} ${p.lastName}`.trim()}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; event: string }> }) {
  const { slug, event } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <CheckIn eventSlug={event} />
    </WorkspacePage>
  );
}
