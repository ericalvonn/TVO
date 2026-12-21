"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";
import { Messages, useAction } from "@/components/ui";
import { api } from "@/lib/api";
import type { Evidence, Knowledge, Question, Results, Task } from "@/lib/roadmap";

/** The data behind a recommendation, shown plainly. */
export function EvidenceList({ evidence }: { evidence: Evidence[] }) {
  if (!evidence.length) return null;
  return (
    <details className="pb-evidence">
      <summary className="pb-link-button">What this is based on</summary>
      <ul className="pb-list" style={{ marginTop: 8 }}>
        {evidence.map((e, i) => (
          <li key={i}>
            <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
              {e.source}
            </span>
            <p style={{ margin: 0 }}>
              <strong>{e.label}</strong> {e.value}
            </p>
          </li>
        ))}
      </ul>
    </details>
  );
}

export function GuideText({ k }: { k: Knowledge }) {
  return (
    <div className="pb-card pb-card--cream" style={{ margin: "12px 0" }}>
      <h4 style={{ margin: "0 0 4px" }}>{k.title}</h4>
      <p className="pb-muted" style={{ margin: "0 0 8px", fontSize: "0.875rem" }}>
        About {k.minutes} minutes
      </p>
      {k.body.split(/\n\n+/).map((p, i) => (
        <p key={i} style={{ margin: "0 0 8px" }}>
          {p}
        </p>
      ))}
    </div>
  );
}

const REQUEST_STATUS: Record<string, string> = {
  requested: "Sent to the studio",
  awaiting_approval: "Waiting for your approval",
  approved: "Approved; the studio will start soon",
  in_progress: "The studio is on it",
  done: "Done",
};

/**
 * A roadmap step with Guide me (explains here), Assist me (opens the page that
 * does it) and Handle it for me (asks the studio). The suggested one is first.
 */
export function TaskCard({
  slug,
  task,
  guide,
  why,
  heading = "h3",
  onChanged,
  children,
}: {
  slug: string;
  task: Pick<
    Task,
    "id" | "title" | "suggestedMode" | "mode" | "knowledgeSlug" | "assistHref" | "status"
  > & {
    serviceRequestStatus?: string | null;
  };
  guide?: Knowledge | null;
  why?: string;
  heading?: "h3" | "h4";
  onChanged?: () => void;
  children?: React.ReactNode;
}) {
  const router = useRouter();
  const act = useAction();
  const [shown, setShown] = useState<Knowledge | null>(null);
  const guideId = useId();
  const H = heading;
  const handled = task.mode === "handle";
  const start = (mode: "guide" | "assist" | "handle") =>
    act.run(async () => {
      const r = await api<{
        mode: string;
        guide: Knowledge | null;
        href: string | null;
        serviceRequestId: string | null;
      }>(`/api/ws/${slug}/tasks/${task.id}/start`, { body: { mode } });
      if (mode === "guide") {
        setShown(r.guide ?? guide ?? null);
        return r.guide || guide
          ? undefined
          : "There's no written guide for this one yet. Try Assist me, or ask the studio.";
      }
      if (mode === "assist" && r.href) {
        router.push(r.href);
        return undefined;
      }
      if (mode === "handle") {
        onChanged?.();
        return "Sent to your studio. They'll scope it and tell you before any extra time is used.";
      }
      return "This one doesn't have a page to open. Try Guide me, or ask the studio.";
    });
  const close = (status: "done" | "dismissed") =>
    act.run(async () => {
      await api(`/api/ws/${slug}/tasks/${task.id}/close`, { body: { status } });
      onChanged?.();
    });

  const buttons: { mode: "guide" | "assist" | "handle"; label: string }[] = [
    { mode: "guide", label: "Guide me" },
    ...(task.assistHref ? [{ mode: "assist" as const, label: "Assist me" }] : []),
    { mode: "handle", label: "Handle it for me" },
  ];
  buttons.sort((a, b) =>
    a.mode === task.suggestedMode ? -1 : b.mode === task.suggestedMode ? 1 : 0,
  );

  return (
    <div>
      <H style={{ marginTop: 0 }}>{task.title}</H>
      {why && <p className="pb-muted">{why}</p>}
      {children}
      {shown && (
        <div id={guideId}>
          <GuideText k={shown} />
        </div>
      )}
      {task.status === "open" && (
        <>
          {handled ? (
            <p>
              <span className="pb-badge">
                {REQUEST_STATUS[task.serviceRequestStatus ?? "requested"] ?? "Sent to the studio"}
              </span>{" "}
              <Link href={`/w/${slug}/studio-work`}>See studio work</Link>
            </p>
          ) : (
            <div className="pb-row">
              {buttons.map((b, i) => (
                <button
                  key={b.mode}
                  type="button"
                  className={i === 0 ? "pb-button" : "pb-button pb-button--quiet"}
                  disabled={act.busy}
                  aria-expanded={b.mode === "guide" ? shown !== null : undefined}
                  aria-controls={b.mode === "guide" && shown ? guideId : undefined}
                  onClick={() =>
                    b.mode === "guide" && shown ? setShown(null) : void start(b.mode)
                  }
                >
                  {b.label}
                </button>
              ))}
            </div>
          )}
          <div className="pb-row" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="pb-link-button"
              disabled={act.busy}
              onClick={() => void close("done")}
            >
              Mark it done
            </button>
            {!handled && (
              <button
                type="button"
                className="pb-link-button"
                disabled={act.busy}
                onClick={() => void close("dismissed")}
              >
                Not for us
              </button>
            )}
          </div>
        </>
      )}
      <Messages error={act.error} done={act.done} />
    </div>
  );
}

/** Scores as labeled bars; the numbers are in the text, the bars are decoration. */
export function ResultsView({ r, heading = "h2" }: { r: Results; heading?: "h2" | "h3" }) {
  const H = heading;
  return (
    <div>
      <p
        style={{
          fontFamily: "var(--pb-font-display)",
          fontSize: "2.5rem",
          lineHeight: 1,
          margin: "0 0 4px",
        }}
      >
        {r.overall}%
      </p>
      <p className="pb-muted">Overall. Higher means stronger.</p>
      <H className="pb-sr">Scores by area</H>
      <ul className="pb-list" style={{ maxWidth: 520 }}>
        {r.areas.map((a) => (
          <li key={a.key}>
            <div className="pb-row" style={{ justifyContent: "space-between" }}>
              <span>{a.name}</span>
              <strong>{a.score}%</strong>
            </div>
            <div className="pb-meter" aria-hidden="true">
              <span style={{ width: `${a.score}%` }} />
            </div>
          </li>
        ))}
      </ul>
      <div className="pb-card pb-card--cream" style={{ marginTop: 16 }}>
        <p style={{ margin: "0 0 4px" }}>
          <strong>Start with:</strong> {r.focus.name}
        </p>
        <p style={{ margin: "0 0 4px" }}>
          <strong>Your strongest area:</strong> {r.strongest.name}
        </p>
        <p style={{ margin: 0 }}>
          <strong>Holding you back most:</strong> {r.holdingBack.name}
        </p>
      </div>
    </div>
  );
}

/** All twelve questions on one page, each a group of radio buttons. */
export function DiagnosticForm({
  questions,
  initial,
  onSubmit,
  busy,
}: {
  questions: Question[];
  initial?: Record<string, string>;
  onSubmit: (answers: Record<string, string>) => void;
  busy: boolean;
}) {
  const [answers, setAnswers] = useState<Record<string, string>>(initial ?? {});
  const [missing, setMissing] = useState<string[]>([]);
  const base = useId();
  const done = questions.filter((q) => answers[q.id]).length;
  return (
    <form
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        const miss = questions.filter((q) => !answers[q.id]).map((q) => q.id);
        setMissing(miss);
        if (miss.length) {
          document.querySelector<HTMLInputElement>(`input[name="${base}-${miss[0]}"]`)?.focus();
          return;
        }
        onSubmit(answers);
      }}
    >
      <p className="pb-muted" aria-live="polite">
        {done} of {questions.length} answered
      </p>
      {questions.map((q, i) => {
        const err = missing.includes(q.id);
        return (
          <fieldset
            key={q.id}
            className="pb-card"
            style={{ margin: "0 0 16px" }}
            aria-invalid={err || undefined}
            aria-describedby={`${base}-${q.id}-help${err ? ` ${base}-${q.id}-err` : ""}`}
          >
            <legend style={{ fontWeight: 700, padding: 0, marginBottom: 4 }}>
              {i + 1}. {q.prompt}
            </legend>
            <p className="pb-muted" id={`${base}-${q.id}-help`} style={{ margin: "0 0 8px" }}>
              {q.help}
            </p>
            {q.options.map((o) => (
              <label key={o.value} className="pb-check">
                <input
                  type="radio"
                  name={`${base}-${q.id}`}
                  value={o.value}
                  checked={answers[q.id] === o.value}
                  onChange={() => {
                    setAnswers((a) => ({ ...a, [q.id]: o.value }));
                    setMissing((m) => m.filter((x) => x !== q.id));
                  }}
                />
                <span>{o.label}</span>
              </label>
            ))}
            {err && (
              <p
                id={`${base}-${q.id}-err`}
                className="pb-hint"
                style={{ color: "var(--pb-danger)", margin: "4px 0 0" }}
              >
                Choose the answer that fits best.
              </p>
            )}
          </fieldset>
        );
      })}
      {missing.length > 0 && (
        <p role="alert" style={{ color: "var(--pb-danger)", fontWeight: 600 }}>
          {missing.length === 1
            ? "One question still needs an answer."
            : `${missing.length} questions still need an answer.`}
        </p>
      )}
      <button type="submit" className="pb-button pb-button--accent" disabled={busy}>
        {busy ? "Adding it up…" : "See my results"}
      </button>
    </form>
  );
}
