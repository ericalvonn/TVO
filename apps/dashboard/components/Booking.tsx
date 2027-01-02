"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { isoDay, timeOf, type BookingSetup } from "@/lib/scheduling";
import { useWs } from "./Workspace";
import { Alert, EmptyState, Field, Messages, Select, TextArea, useAction, useApi } from "./ui";

/** Open times for a service on one day, for booking or moving. */
export function SlotPicker({
  service,
  tz,
  onPick,
  picked,
  on,
}: {
  /** The day to start on. */
  on?: string;
  service: string;
  tz: string;
  picked: string | null;
  onPick: (iso: string) => void;
}) {
  const ws = useWs();
  const [day, setDay] = useState(on && on >= isoDay(tz) ? on : isoDay(tz, 1));
  const slots = useApi<{ slots: string[] }>(
    service ? `/api/ws/${ws.slug}/booking/${service}/slots?from=${day}&to=${day}` : null,
  );
  return (
    <div className="pb-stack">
      <Field
        label="Day"
        type="date"
        value={day}
        min={isoDay(tz)}
        onChange={(e) => setDay(e.target.value)}
      />
      {slots.error && <Alert kind="error">{slots.error.message}</Alert>}
      {slots.data &&
        (slots.data.slots.length ? (
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, marginBottom: 8 }}>Open times</legend>
            <div className="pb-row" style={{ gap: 8 }}>
              {slots.data.slots.map((t) => (
                <button
                  key={t}
                  type="button"
                  className="pb-button pb-button--quiet"
                  aria-pressed={picked === t}
                  style={
                    picked === t
                      ? { background: "var(--pb-cream)", borderColor: "var(--pb-ink)" }
                      : undefined
                  }
                  onClick={() => onPick(t)}
                >
                  {timeOf(t, tz)}
                </button>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="pb-muted">No open times that day. Try another day.</p>
        ))}
    </div>
  );
}

/** Books an appointment for someone, and emails them. */
export function BookForContact({
  setup,
  on,
  onBooked,
}: {
  setup: BookingSetup;
  on?: string;
  onBooked: () => void;
}) {
  const ws = useWs();
  const act = useAction();
  const services = setup.services.filter((s) => s.status === "active" && s.staff.length);
  const [service, setService] = useState(services[0]?.slug ?? "");
  const [q, setQ] = useState("");
  const [contactId, setContactId] = useState("");
  const [time, setTime] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [notes, setNotes] = useState("");
  const found = useApi<{ contacts: { id: string; name: string; email: string | null }[] }>(
    q.trim().length >= 2
      ? `/api/orgs/${ws.slug}/contacts?q=${encodeURIComponent(q.trim())}&limit=8`
      : null,
  );
  const svc = services.find((s) => s.slug === service);
  if (!services.length)
    return (
      <EmptyState title="No services to book yet">
        Add a service and who offers it on the Booking page.
      </EmptyState>
    );
  return (
    <form
      className="pb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        if (!contactId) return act.setError(`Choose who the appointment is for.`);
        if (!time) return act.setError("Pick a time.");
        void act.run(async () => {
          await api(`/api/ws/${ws.slug}/appointments`, {
            body: { service, startsAt: time, contactId, address, notes },
          });
          setTime(null);
          onBooked();
        }, "Booked. We emailed them a confirmation with a link to change or cancel.");
      }}
    >
      <Select
        label="Service"
        value={service}
        onChange={(e) => {
          setService(e.target.value);
          setTime(null);
        }}
      >
        {services.map((s) => (
          <option key={s.slug} value={s.slug}>
            {s.name}
          </option>
        ))}
      </Select>
      <Field
        label={`Find the ${ws.labels.contact.toLowerCase()}`}
        hint="Type at least two letters of a name or email."
        value={q}
        onChange={(e) => {
          setQ(e.target.value);
          setContactId("");
        }}
      />
      {found.data &&
        (found.data.contacts.length ? (
          <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
            <legend style={{ fontWeight: 600, marginBottom: 8 }}>Choose one</legend>
            <div className="pb-stack" style={{ gap: 4 }}>
              {found.data.contacts.map((c) => (
                <label key={c.id} className="pb-check">
                  <input
                    type="radio"
                    name="contact"
                    checked={contactId === c.id}
                    onChange={() => setContactId(c.id)}
                  />
                  <span>
                    {c.name}
                    {c.email ? ` · ${c.email}` : ""}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
        ) : (
          <p className="pb-muted">No one matches. Add them in {ws.labels.contacts} first.</p>
        ))}
      {service && (
        <SlotPicker service={service} on={on} tz={setup.timezone} picked={time} onPick={setTime} />
      )}
      {svc?.locationType === "travel" && (
        <Field
          label="Where to meet them (required)"
          value={address}
          onChange={(e) => setAddress(e.target.value)}
        />
      )}
      <TextArea
        label="Note for the appointment (optional)"
        hint="Never include Social Security, bank or card numbers."
        value={notes}
        onChange={(e) => setNotes(e.target.value)}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Book and email them
        </button>
      </div>
    </form>
  );
}
