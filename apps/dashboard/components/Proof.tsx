"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useId, useState, type FormEvent, type ReactNode } from "react";
import { useWs } from "@/components/Workspace";
import {
  Alert,
  Checkbox,
  Field,
  Messages,
  Select,
  TextArea,
  formatDay,
  useAction,
  useApi,
} from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { KIND_NAMES, METRIC_NAMES, type Evidence, type Overview } from "@/lib/proof";

/** Loads what the Proof Room shows this person, and the sub-navigation. */
export function useProof() {
  const ws = useWs();
  const allowed = ws.manage || ws.role === "staff";
  const r = useApi<Overview>(allowed ? `/api/ws/${ws.slug}/proof` : null);
  return { ...r, allowed, base: `${ws.base}/proof` };
}

export function ProofFrame({
  overview,
  error,
  allowed,
  children,
}: {
  overview: Overview | null;
  error: { status: number; message: string } | null;
  allowed: boolean;
  children: ReactNode;
}) {
  const ws = useWs();
  const pathname = usePathname();
  if (!allowed)
    return (
      <Alert kind="info">
        The Proof Room is for owners, managers and staff. Ask an owner if you need something from
        it.
      </Alert>
    );
  if (error?.status === 403)
    return (
      <>
        <h1>The Proof Room</h1>
        <Alert kind="info">
          The Proof Room comes with the Growth plan. Ask the studio about adding it.
        </Alert>
      </>
    );
  if (error) return <Alert kind="error">{error.message}</Alert>;
  if (!overview) return <p className="pb-muted">Loading…</p>;
  const base = `${ws.base}/proof`;
  const tabs = [
    { href: base, label: "Overview", exact: true },
    ...(overview.modules.vault
      ? [
          { href: `${base}/vault`, label: "Evidence vault" },
          { href: `${base}/applications`, label: "Applications" },
        ]
      : []),
    ...(overview.modules.portfolios ? [{ href: `${base}/portfolios`, label: "Portfolios" }] : []),
    ...(overview.modules.credit ? [{ href: `${base}/credit`, label: "Business credit" }] : []),
  ];
  const current = (t: { href: string; exact?: boolean }) =>
    t.exact ? pathname === t.href : pathname.startsWith(t.href);
  return (
    <>
      <nav aria-label="Proof Room" className="pb-row" style={{ gap: 4, marginBottom: 16 }}>
        {tabs.map((t) => (
          <Link
            key={t.href}
            href={t.href}
            className="pb-button pb-button--quiet"
            aria-current={current(t) ? "page" : undefined}
            style={current(t) ? { background: "var(--pb-cream)" } : undefined}
          >
            {t.label}
          </Link>
        ))}
      </nav>
      {!overview.canEdit && (
        <Alert kind="info">
          You can look through everything here. Owners and managers make changes.
        </Alert>
      )}
      {children}
    </>
  );
}

export function ExpiryBadge({ e }: { e: Pick<Evidence, "expiry" | "expiresOn"> }) {
  if (!e.expiresOn) return null;
  if (e.expiry === "expired")
    return <span className="pb-badge pb-badge--sensitive">Expired {formatDay(e.expiresOn)}</span>;
  if (e.expiry === "soon")
    return <span className="pb-badge pb-badge--warn">Expires {formatDay(e.expiresOn)}</span>;
  return <span className="pb-badge">Good through {formatDay(e.expiresOn)}</span>;
}

/** One piece of evidence: what it says, where it came from and how current it is. */
export function EvidenceSummary({ e, heading = "h3" }: { e: Evidence; heading?: "h3" | "h4" }) {
  const H = heading;
  return (
    <div>
      <p className="pb-row" style={{ gap: 6, margin: "0 0 4px" }}>
        <span className="pb-badge">{e.kindName}</span>
        {e.program && <span className="pb-badge">{e.program}</span>}
        {e.verified && <span className="pb-badge pb-badge--shared">Checked</span>}
        <ExpiryBadge e={e} />
        {e.archived && <span className="pb-badge">Archived</span>}
      </p>
      <H style={{ margin: "0 0 4px" }}>{e.title}</H>
      {e.figure && (
        <p style={{ margin: "0 0 4px", fontSize: "1.25rem" }}>
          <strong>{e.figure}</strong>
          {e.when && <span className="pb-muted"> · {e.when}</span>}
        </p>
      )}
      {!e.figure && e.when && (
        <p className="pb-muted" style={{ margin: "0 0 4px" }}>
          {e.when}
        </p>
      )}
      {e.description && <p style={{ margin: "0 0 4px" }}>{e.description}</p>}
      {e.autoMetric && (
        <p className="pb-muted" style={{ margin: "0 0 4px", fontSize: "0.9rem" }}>
          {e.valueEdited
            ? `You changed this figure by hand. Our count says ${e.autoValue ?? 0}: ${e.howCounted}`
            : e.howCounted}
        </p>
      )}
      {e.source && !(e.autoMetric && !e.valueEdited) && (
        <p className="pb-muted" style={{ margin: "0 0 4px", fontSize: "0.9rem" }}>
          Source: {e.source}
        </p>
      )}
      {e.links.length > 0 && (
        <p className="pb-muted" style={{ margin: 0, fontSize: "0.9rem" }}>
          Tied to {e.links.map((l) => l.name).join(", ")}
        </p>
      )}
    </div>
  );
}

const today = () => new Date().toLocaleDateString("en-CA");
const yearStart = () => `${new Date().getFullYear()}-01-01`;

/** Add or change a piece of evidence. Counted figures pick what to count and when. */
export function EvidenceForm({
  initial,
  onSaved,
  onCancel,
}: {
  initial?: Evidence;
  onSaved: (e: Evidence) => void;
  onCancel?: () => void;
}) {
  const ws = useWs();
  const act = useAction();
  const [counted, setCounted] = useState(!!initial?.autoMetric);
  const [f, setF] = useState({
    kind: initial?.kind ?? "outcome",
    title: initial?.title ?? "",
    description: initial?.description ?? "",
    value: initial?.value === null || initial?.value === undefined ? "" : String(initial.value),
    unit: initial?.unit ?? "",
    occurredOn: initial?.occurredOn ?? "",
    periodStart: initial?.periodStart ?? "",
    periodEnd: initial?.periodEnd ?? "",
    source: initial?.enteredSource ?? "",
    program: initial?.program ?? "",
    verified: initial?.verified ?? false,
    expiresOn: initial?.expiresOn ?? "",
    autoMetric: initial?.autoMetric ?? "people_served",
  });
  const set = (k: keyof typeof f) => (v: string | boolean) => setF((x) => ({ ...x, [k]: v }));
  const isAuto = initial ? !!initial.autoMetric : counted;
  const needsExpiry = ["license", "insurance", "certification"].includes(f.kind);

  const submit = (ev: FormEvent) => {
    ev.preventDefault();
    void act.run(async () => {
      const value = f.value.trim() === "" ? null : Number(f.value.replace(/,/g, ""));
      if (value !== null && !Number.isFinite(value))
        throw new ApiFailure(422, "invalid", "Use digits for the figure, like 214 or 87.5.");
      const body: Record<string, unknown> = {
        kind: isAuto ? "metric" : f.kind,
        title: f.title,
        description: f.description,
        unit: f.unit,
        occurredOn: f.occurredOn || null,
        periodStart: f.periodStart || null,
        periodEnd: f.periodEnd || null,
        source: f.source,
        program: f.program,
        verified: f.verified,
        expiresOn: f.expiresOn || null,
      };
      // A counted figure keeps its count unless someone types over it.
      if (!isAuto || (initial && value !== initial.value)) body.value = value;
      if (!initial && isAuto) body.autoMetric = f.autoMetric;
      const saved = initial
        ? await api<Evidence>(`/api/ws/${ws.slug}/proof/evidence/${initial.id}`, {
            method: "PATCH",
            body,
          })
        : await api<Evidence>(`/api/ws/${ws.slug}/proof/evidence`, { body });
      onSaved(saved);
    });
  };

  return (
    <form onSubmit={submit} className="pb-stack" noValidate>
      {!initial && (
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontWeight: 700, marginBottom: 4 }}>What kind of evidence?</legend>
          <label className="pb-check">
            <input
              type="radio"
              name="ev-counted"
              checked={!counted}
              onChange={() => setCounted(false)}
            />
            <span>Something I&apos;ll enter (a result, document, testimonial…)</span>
          </label>
          <label className="pb-check">
            <input
              type="radio"
              name="ev-counted"
              checked={counted}
              onChange={() => {
                setCounted(true);
                setF((x) => ({
                  ...x,
                  periodStart: x.periodStart || yearStart(),
                  periodEnd: x.periodEnd || today(),
                }));
              }}
            />
            <span>A figure counted from our workspace</span>
          </label>
        </fieldset>
      )}
      {isAuto && !initial && (
        <Select
          label="What to count"
          value={f.autoMetric}
          onChange={(e) => set("autoMetric")(e.target.value)}
        >
          {Object.entries(METRIC_NAMES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      )}
      {!isAuto && (
        <Select label="Kind" value={f.kind} onChange={(e) => set("kind")(e.target.value)}>
          {Object.entries(KIND_NAMES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
      )}
      <Field
        label="Title"
        required
        value={f.title}
        onChange={(e) => set("title")(e.target.value)}
        hint="What a funder would read first, like “Families housed six months later”."
      />
      <TextArea
        label="Details"
        rows={3}
        value={f.description}
        onChange={(e) => set("description")(e.target.value)}
        hint="For a testimonial, the quote. Leave out names, card and account numbers."
      />
      {(isAuto ? !!initial : true) && (
        <div className="pb-grid">
          <Field
            label={isAuto ? "Figure (change only to correct the count)" : "Figure, if any"}
            inputMode="decimal"
            value={f.value}
            onChange={(e) => set("value")(e.target.value)}
          />
          <Field
            label="Unit"
            hint="people, families, percent…"
            value={f.unit}
            onChange={(e) => set("unit")(e.target.value)}
          />
        </div>
      )}
      {isAuto && !initial && (
        <Field
          label="Unit"
          hint="people, cases, visits…"
          value={f.unit}
          onChange={(e) => set("unit")(e.target.value)}
        />
      )}
      <div className="pb-grid">
        <Field
          label={isAuto ? "Count from" : "Period starts"}
          type="date"
          required={isAuto}
          value={f.periodStart}
          onChange={(e) => set("periodStart")(e.target.value)}
        />
        <Field
          label={isAuto ? "Count through" : "Period ends"}
          type="date"
          required={isAuto}
          value={f.periodEnd}
          onChange={(e) => set("periodEnd")(e.target.value)}
        />
      </div>
      {!isAuto && (
        <div className="pb-grid">
          <Field
            label="Date, if it's a single day"
            type="date"
            value={f.occurredOn}
            onChange={(e) => set("occurredOn")(e.target.value)}
          />
          <Field
            label={needsExpiry ? "Expires" : "Expires, if it does"}
            type="date"
            value={f.expiresOn}
            onChange={(e) => set("expiresOn")(e.target.value)}
            hint={needsExpiry ? "We'll remind owners and managers 30 days before." : undefined}
          />
        </div>
      )}
      {!isAuto && (
        <Field
          label="Where this comes from"
          hint="Annual report, intake records, the letter itself…"
          value={f.source}
          onChange={(e) => set("source")(e.target.value)}
        />
      )}
      <Field
        label="Program, if it belongs to one"
        value={f.program}
        onChange={(e) => set("program")(e.target.value)}
      />
      <Checkbox
        label="Someone has checked this against the records"
        checked={f.verified}
        onChange={(e) => set("verified")(e.target.checked)}
      />
      <Messages error={act.error} done={null} />
      <div className="pb-row">
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          {initial ? "Save changes" : isAuto ? "Count it and add it" : "Add to the vault"}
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

/** Checkboxes over the vault, with suggested items first. */
export function EvidencePicker({
  legend,
  evidence,
  selected,
  suggestions = [],
  onChange,
  disabled,
}: {
  legend: string;
  evidence: Evidence[];
  selected: string[];
  suggestions?: string[];
  onChange: (ids: string[]) => void;
  disabled?: boolean;
}) {
  const id = useId();
  const sorted = [...evidence].sort(
    (a, b) =>
      Number(selected.includes(b.id)) - Number(selected.includes(a.id)) ||
      Number(suggestions.includes(b.id)) - Number(suggestions.includes(a.id)),
  );
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0 }} aria-describedby={`${id}-h`}>
      <legend style={{ fontWeight: 700, marginBottom: 4 }}>{legend}</legend>
      <p id={`${id}-h`} className="pb-hint pb-muted" style={{ margin: "0 0 4px" }}>
        {suggestions.length ? "Suggested items are marked." : "Choose from your vault."}
      </p>
      <div style={{ maxHeight: 280, overflowY: "auto" }}>
        {sorted.map((e) => (
          <label key={e.id} className="pb-check">
            <input
              type="checkbox"
              disabled={disabled}
              checked={selected.includes(e.id)}
              onChange={(ev) =>
                onChange(
                  ev.target.checked ? [...selected, e.id] : selected.filter((x) => x !== e.id),
                )
              }
            />
            <span>
              {e.title}
              {e.figure ? ` (${e.figure})` : ""}
              {suggestions.includes(e.id) && (
                <span className="pb-badge" style={{ marginLeft: 6 }}>
                  Suggested
                </span>
              )}
              {e.expiry === "expired" && (
                <span className="pb-badge pb-badge--sensitive" style={{ marginLeft: 6 }}>
                  Expired
                </span>
              )}
            </span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}
