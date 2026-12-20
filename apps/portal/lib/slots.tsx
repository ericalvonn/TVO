"use client";

import { useEffect, useState } from "react";
import { call } from "./portal";

const day = (tz: string, plus = 0) =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(Date.now() + plus * 86_400_000));
const zoneName = (tz: string) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, timeZoneName: "longGeneric" })
    .formatToParts(new Date())
    .find((x) => x.type === "timeZoneName")?.value ?? tz.replace(/_/g, " ");
const fmt = (iso: string, tz: string, o: Intl.DateTimeFormatOptions) =>
  new Intl.DateTimeFormat("en-US", { timeZone: tz, ...o }).format(new Date(iso));

/** Pick a day, then a time, from the service's open times (two weeks at a time). */
export function SlotChooser({
  slug,
  service,
  timezone,
  busy,
  actionLabel,
  onChoose,
}: {
  slug: string;
  service: string;
  timezone: string;
  busy: boolean;
  actionLabel: string;
  onChoose: (startsAt: string) => void;
}) {
  const [offset, setOffset] = useState(0);
  const [slots, setSlots] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dayKey, setDayKey] = useState<string | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  useEffect(() => {
    setSlots(null);
    call<{ slots: string[] }>(
      `/api/public/orgs/${slug}/booking/${service}/slots?from=${day(timezone, offset)}&to=${day(timezone, offset + 13)}`,
    ).then(
      (r) => setSlots(r.slots),
      () => setError("We couldn't load open times. Please try again."),
    );
  }, [slug, service, timezone, offset]);
  const byDay = new Map<string, string[]>();
  for (const t of slots ?? []) {
    const k = fmt(t, timezone, { weekday: "long", month: "long", day: "numeric" });
    if (!byDay.has(k)) byDay.set(k, []);
    byDay.get(k)!.push(t);
  }
  const times = dayKey ? (byDay.get(dayKey) ?? []) : [];
  return (
    <div className="pb-stack">
      {error && (
        <div className="pb-alert pb-alert--error" role="alert">
          {error}
        </div>
      )}
      {!slots && !error && <p role="status">Finding open times…</p>}
      {slots && (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 700, marginBottom: 8 }}>
            {byDay.size
              ? `Choose a day (times in ${zoneName(timezone)})`
              : "No open times in these two weeks"}
          </legend>
          <div className="pb-row" style={{ gap: 8 }}>
            {[...byDay.keys()].map((k) => (
              <button
                key={k}
                type="button"
                className="pb-button pb-button--quiet"
                aria-pressed={dayKey === k}
                style={dayKey === k ? { background: "var(--pb-cream)" } : undefined}
                onClick={() => {
                  setDayKey(k);
                  setPicked(null);
                }}
              >
                {k}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      <div className="pb-row">
        {offset > 0 && (
          <button
            type="button"
            className="pb-link-button"
            onClick={() => {
              setOffset(offset - 14);
              setDayKey(null);
            }}
          >
            Earlier dates
          </button>
        )}
        <button
          type="button"
          className="pb-link-button"
          onClick={() => {
            setOffset(offset + 14);
            setDayKey(null);
          }}
        >
          Later dates
        </button>
      </div>
      {dayKey && (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 700, marginBottom: 8 }}>Times on {dayKey}</legend>
          <div className="pb-row" style={{ gap: 8 }}>
            {times.map((t) => (
              <button
                key={t}
                type="button"
                className="pb-button pb-button--quiet"
                aria-pressed={picked === t}
                style={picked === t ? { background: "var(--pb-cream)" } : undefined}
                onClick={() => setPicked(t)}
              >
                {fmt(t, timezone, { hour: "numeric", minute: "2-digit" })}
              </button>
            ))}
          </div>
        </fieldset>
      )}
      {picked && (
        <div>
          <button
            type="button"
            className="pb-button pb-button--accent"
            disabled={busy}
            onClick={() => onChoose(picked)}
          >
            {actionLabel}: {dayKey}, {fmt(picked, timezone, { hour: "numeric", minute: "2-digit" })}
          </button>
        </div>
      )}
    </div>
  );
}
