"use client";

import Link from "next/link";
import {
  useCallback,
  useEffect,
  useId,
  useState,
  type InputHTMLAttributes,
  type ReactNode,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { api, ApiFailure } from "@/lib/api";
import { Icon, type IconName } from "./Icon";

export function Field({
  label,
  hint,
  error,
  ...props
}: { label: string; hint?: string; error?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div className="pb-field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className="pb-hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <input
        id={id}
        className="pb-input"
        aria-invalid={error ? true : undefined}
        aria-describedby={
          [hint && `${id}-hint`, error && `${id}-err`].filter(Boolean).join(" ") || undefined
        }
        {...props}
      />
      {error && (
        <span id={`${id}-err`} className="pb-hint" style={{ color: "var(--pb-danger)" }}>
          {error}
        </span>
      )}
    </div>
  );
}

export function Select({
  label,
  hint,
  children,
  ...props
}: {
  label: string;
  hint?: string;
  children: ReactNode;
} & SelectHTMLAttributes<HTMLSelectElement>) {
  const id = useId();
  return (
    <div className="pb-field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className="pb-hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <select
        id={id}
        className="pb-select"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...props}
      >
        {children}
      </select>
    </div>
  );
}

export function Alert({
  kind,
  children,
}: {
  kind: "error" | "success" | "info";
  children: ReactNode;
}) {
  return (
    <div className={`pb-alert pb-alert--${kind}`} role={kind === "error" ? "alert" : "status"}>
      {children}
    </div>
  );
}

/** A page's name, one line about it, and its main action. */
export function PageHead({
  title,
  children,
  actions,
}: {
  title: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <div className="d-head">
      <div>
        <h1>{title}</h1>
        {children && <p>{children}</p>}
      </div>
      {actions && <div className="pb-row">{actions}</div>}
    </div>
  );
}

/** One number in a row of them, with its icon. */
export function Stat({
  label,
  value,
  note,
  icon,
  href,
}: {
  label: string;
  value: ReactNode;
  note?: ReactNode;
  icon?: IconName;
  href?: string;
}) {
  const inside = (
    <>
      <span>
        {label}
        {icon && (
          <span className="d-tile">
            <Icon name={icon} />
          </span>
        )}
      </span>
      <strong>{value}</strong>
      <span>{note ?? "\u00a0"}</span>
    </>
  );
  return href ? (
    <Link className="d-stat" href={href}>
      {inside}
    </Link>
  ) : (
    <div className="d-stat">{inside}</div>
  );
}

/** A choice between two or three views, as joined buttons. */
export function Toggle<T extends string>({
  label,
  value,
  options,
  onChange,
}: {
  label: string;
  value: T;
  options: [T, string][];
  onChange: (v: T) => void;
}) {
  return (
    <div className="d-toggle d-card-toggle" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} type="button" aria-pressed={v === value} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function EmptyState({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="pb-card pb-card--cream">
      <h3>{title}</h3>
      {children && (
        <p className="pb-muted" style={{ margin: 0 }}>
          {children}
        </p>
      )}
    </div>
  );
}

export function formatDate(d: string | Date) {
  return new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}

export function TextArea({
  label,
  hint,
  ...props
}: { label: string; hint?: string } & TextareaHTMLAttributes<HTMLTextAreaElement>) {
  const id = useId();
  return (
    <div className="pb-field">
      <label htmlFor={id}>{label}</label>
      {hint && (
        <span className="pb-hint" id={`${id}-hint`}>
          {hint}
        </span>
      )}
      <textarea
        id={id}
        className="pb-textarea"
        aria-describedby={hint ? `${id}-hint` : undefined}
        {...props}
      />
    </div>
  );
}

export function Checkbox({
  label,
  hint,
  ...props
}: { label: ReactNode; hint?: string } & InputHTMLAttributes<HTMLInputElement>) {
  const id = useId();
  return (
    <div>
      <label className="pb-check" htmlFor={id}>
        <input
          id={id}
          type="checkbox"
          aria-describedby={hint ? `${id}-hint` : undefined}
          {...props}
        />
        <span>{label}</span>
      </label>
      {hint && (
        <span className="pb-hint pb-muted" id={`${id}-hint`} style={{ fontSize: "0.875rem" }}>
          {hint}
        </span>
      )}
    </div>
  );
}

/** Loads a path from the API; `reload` fetches it again after a change. */
export function useApi<T>(path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<ApiFailure | null>(null);
  const reload = useCallback(async () => {
    if (!path) return;
    try {
      setData(await api<T>(path));
      setError(null);
    } catch (e) {
      setError(e instanceof ApiFailure ? e : new ApiFailure(0, "error", "Something went wrong."));
    }
  }, [path]);
  useEffect(() => {
    void reload();
  }, [reload]);
  return { data, error, reload, setData };
}

/** Runs an action, keeping a busy flag and a plain-language error or success message. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = useCallback(async (fn: () => Promise<unknown>, success?: string) => {
    setBusy(true);
    setError(null);
    setDone(null);
    try {
      const msg = await fn();
      if (typeof msg === "string") setDone(msg);
      else if (success) setDone(success);
      return true;
    } catch (e) {
      if (e instanceof ApiFailure) {
        setError(e.issues?.length ? e.issues.map((i) => i.message).join(" ") : e.message);
      } else setError("Something went wrong. Please try again.");
      return false;
    } finally {
      setBusy(false);
    }
  }, []);
  return { busy, error, done, run, setError };
}

export function Messages({ error, done }: { error: string | null; done: string | null }) {
  return (
    <>
      {error && <Alert kind="error">{error}</Alert>}
      {done && <Alert kind="success">{done}</Alert>}
    </>
  );
}

export function formatDay(d: string) {
  return new Date(d.length === 10 ? `${d}T12:00:00` : d).toLocaleDateString("en-US", {
    dateStyle: "medium",
  });
}

export function formatMinutes(m: number) {
  const h = Math.floor(m / 60);
  const r = m % 60;
  if (!h) return `${r} min`;
  return r ? `${h} hr ${r} min` : `${h} hr`;
}

export function formatMoney(cents: number) {
  return (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD" });
}

export function timeOfDay(iso: string, timeZone: string) {
  return new Date(iso).toLocaleTimeString("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  });
}
