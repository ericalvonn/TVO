"use client";

import Link from "next/link";
import { use, useEffect, useRef, useState, type FormEvent } from "react";
import { PortalError, PortalPage, call } from "@/lib/portal";

interface FieldDef {
  key: string;
  label: string;
  help: string;
  type: string;
  required: boolean;
  options: string[];
  showIf: { field: string; equals: unknown } | null;
  consentChannel: "email" | "sms" | null;
}
interface PublicForm {
  form: { slug: string; title: string; intro: string; submitLabel: string; fields: FieldDef[] };
}
type Value = string | boolean | string[];

const INPUT_TYPE: Record<string, string> = {
  email: "email",
  phone: "tel",
  number: "number",
  date: "date",
};
const AUTOCOMPLETE: Record<string, string> = { email: "email", phone: "tel" };

function visible(f: FieldDef, answers: Record<string, Value>) {
  if (!f.showIf) return true;
  const v = answers[f.showIf.field];
  return Array.isArray(v) ? v.includes(String(f.showIf.equals)) : v === f.showIf.equals;
}

function Question({
  f,
  value,
  error,
  onChange,
}: {
  f: FieldDef;
  value: Value | undefined;
  error?: string;
  onChange: (v: Value) => void;
}) {
  const id = `q-${f.key}`;
  const describedBy =
    [f.help && `${id}-help`, error && `${id}-err`].filter(Boolean).join(" ") || undefined;
  const label = (
    <>
      {f.label}
      {f.required && <span className="pb-muted"> (required)</span>}
    </>
  );
  const extra = (
    <>
      {f.help && (
        <span className="pb-hint" id={`${id}-help`}>
          {f.help}
        </span>
      )}
      {error && (
        <span className="pb-hint" id={`${id}-err`} style={{ color: "var(--pb-danger)" }}>
          {error}
        </span>
      )}
    </>
  );
  if (f.type === "checkbox" || f.type === "consent")
    return (
      <div className="pb-field">
        <label className="pb-check" htmlFor={id}>
          <input
            id={id}
            type="checkbox"
            checked={value === true}
            aria-invalid={error ? true : undefined}
            aria-describedby={describedBy}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>{label}</span>
        </label>
        {extra}
      </div>
    );
  if (f.type === "multi_select") {
    const chosen = Array.isArray(value) ? value : [];
    return (
      <fieldset
        className="pb-field"
        style={{ border: 0, padding: 0, margin: 0 }}
        aria-describedby={describedBy}
      >
        <legend style={{ fontWeight: 700 }}>{label}</legend>
        {extra}
        {f.options.map((o, i) => (
          <label key={o} className="pb-check" htmlFor={i === 0 ? id : `${id}-${i}`}>
            <input
              id={i === 0 ? id : `${id}-${i}`}
              type="checkbox"
              checked={chosen.includes(o)}
              onChange={(e) =>
                onChange(e.target.checked ? [...chosen, o] : chosen.filter((c) => c !== o))
              }
            />
            <span>{o}</span>
          </label>
        ))}
      </fieldset>
    );
  }
  return (
    <div className="pb-field">
      <label htmlFor={id}>{label}</label>
      {extra}
      {f.type === "select" ? (
        <select
          id={id}
          className="pb-select"
          value={typeof value === "string" ? value : ""}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        >
          <option value="">Choose one</option>
          {f.options.map((o) => (
            <option key={o}>{o}</option>
          ))}
        </select>
      ) : f.type === "long_text" ? (
        <textarea
          id={id}
          className="pb-textarea"
          value={typeof value === "string" ? value : ""}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <input
          id={id}
          className="pb-input"
          type={INPUT_TYPE[f.type] ?? "text"}
          autoComplete={AUTOCOMPLETE[f.type]}
          value={typeof value === "string" ? value : ""}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
          onChange={(e) => onChange(e.target.value)}
        />
      )}
    </div>
  );
}

function FormBody({ slug, form }: { slug: string; form: string }) {
  const [def, setDef] = useState<PublicForm["form"] | null | "missing">(null);
  const [answers, setAnswers] = useState<Record<string, Value>>({});
  const [errors, setErrors] = useState<{ path: string; message: string }[]>([]);
  const [general, setGeneral] = useState<string | null>(null);
  const [done, setDone] = useState<{ reference: string | null; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const summary = useRef<HTMLDivElement>(null);
  const success = useRef<HTMLDivElement>(null);

  useEffect(() => {
    call<PublicForm>(`/api/public/orgs/${slug}/forms/${form}`).then(
      (r) => setDef(r.form),
      () => setDef("missing"),
    );
  }, [slug, form]);
  useEffect(() => {
    if (errors.length || general) summary.current?.focus();
  }, [errors, general]);
  useEffect(() => {
    if (done) success.current?.focus();
  }, [done]);

  if (def === null) return <p role="status">Loading…</p>;
  if (def === "missing") return <h1>That form isn&apos;t available right now</h1>;
  const shown = def.fields.filter((f) => visible(f, answers));

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (def === null || def === "missing") return;
    const missing = shown
      .filter(
        (f) =>
          f.required &&
          (answers[f.key] === undefined || answers[f.key] === "" || answers[f.key] === false),
      )
      .map((f) => ({ path: f.key, message: `Please answer "${f.label}".` }));
    setGeneral(null);
    if (missing.length) return setErrors(missing);
    setErrors([]);
    setBusy(true);
    try {
      const payload = Object.fromEntries(
        shown
          .filter((f) => answers[f.key] !== undefined && answers[f.key] !== "")
          .map((f) => [f.key, answers[f.key]]),
      );
      setDone(await call(`/api/portal/${slug}/forms/${form}`, { answers: payload }));
    } catch (err) {
      if (err instanceof PortalError && err.issues?.length) setErrors(err.issues);
      else setGeneral(err instanceof Error ? err.message : "Something went wrong.");
    } finally {
      setBusy(false);
    }
  }

  if (done)
    return (
      <div ref={success} tabIndex={-1} className="pb-alert pb-alert--success" role="status">
        <h1 style={{ fontSize: "1.5rem" }}>Sent</h1>
        <p>{done.message}</p>
        {done.reference && <p>Your reference number is {done.reference}.</p>}
        <Link href={`/${slug}${done.reference ? `/requests/${done.reference}` : ""}`}>
          {done.reference ? "See its status" : "Back to your portal"}
        </Link>
      </div>
    );

  const errFor = (k: string) => errors.find((x) => x.path === k)?.message;
  return (
    <>
      <h1>{def.title}</h1>
      {def.intro && <p>{def.intro}</p>}
      {(errors.length > 0 || general) && (
        <div
          ref={summary}
          tabIndex={-1}
          className="pb-alert pb-alert--error"
          role="alert"
          style={{ marginBottom: 16 }}
        >
          <p style={{ margin: 0 }}>
            <strong>{general ?? "Please fix these and try again:"}</strong>
          </p>
          {errors.length > 0 && (
            <ul style={{ margin: "8px 0 0" }}>
              {errors.map((x) => (
                <li key={x.path}>
                  <a href={`#q-${x.path}`}>{x.message}</a>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
      <form className="pb-stack" onSubmit={submit} noValidate>
        {shown.map((f) => (
          <Question
            key={f.key}
            f={f}
            value={answers[f.key]}
            error={errFor(f.key)}
            onChange={(v) => setAnswers({ ...answers, [f.key]: v })}
          />
        ))}
        <p className="pb-muted" style={{ fontSize: "0.875rem" }}>
          Please don&apos;t include Social Security, bank or card numbers.
        </p>
        <div>
          <button type="submit" className="pb-button pb-button--accent" disabled={busy}>
            {busy ? "Sending…" : def.submitLabel}
          </button>
        </div>
      </form>
    </>
  );
}

export default function Page({ params }: { params: Promise<{ org: string; form: string }> }) {
  const { org: slug, form } = use(params);
  return <PortalPage slug={slug}>{() => <FormBody slug={slug} form={form} />}</PortalPage>;
}
