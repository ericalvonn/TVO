"use client";

import { useState } from "react";
import type { ContactRow } from "@/lib/types";
import { Field, useApi } from "./ui";
import { useWs } from "./Workspace";

/** Finds one contact by name or email. */
export function ContactPicker({
  label,
  value,
  onChange,
  minorNote = "invoice their guardian",
}: {
  label: string;
  /** Why a child can't be picked. */
  minorNote?: string;
  value: ContactRow | null;
  onChange: (c: ContactRow | null) => void;
}) {
  const ws = useWs();
  const [q, setQ] = useState("");
  const found = useApi<{ contacts: ContactRow[] }>(
    q.trim().length >= 2
      ? `/api/orgs/${ws.slug}/contacts?q=${encodeURIComponent(q.trim())}&limit=6`
      : null,
  );
  if (value)
    return (
      <div className="pb-field">
        <span style={{ fontWeight: 700 }}>{label}</span>
        <p className="pb-row" style={{ margin: 0 }}>
          <span>
            {value.name}
            {value.email ? ` (${value.email})` : " (no email on file)"}
          </span>
          <button type="button" className="pb-link-button" onClick={() => onChange(null)}>
            Choose someone else
          </button>
        </p>
      </div>
    );
  return (
    <div className="pb-stack">
      <Field
        label={label}
        hint="Type at least two letters of a name or email."
        value={q}
        autoComplete="off"
        onChange={(e) => setQ(e.target.value)}
      />
      {q.trim().length >= 2 && found.data && (
        <ul className="pb-list" aria-label="Matching people">
          {found.data.contacts.length === 0 && <li className="pb-muted">Nobody matches.</li>}
          {found.data.contacts.map((c) => (
            <li key={c.id}>
              <button
                type="button"
                className="pb-link-button"
                disabled={c.isMinor}
                onClick={() => onChange(c)}
              >
                {c.name}
                {c.email ? ` (${c.email})` : ""}
                {c.isMinor ? ` (a minor: ${minorNote})` : ""}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
