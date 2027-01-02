"use client";

import Link from "next/link";
import { use, useEffect, useRef, useState } from "react";
import { STAGE, type SmsStatus } from "@/components/Texting";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, Checkbox, Messages, TextArea, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";

interface Question {
  id: string;
  prompt: string;
  help?: string;
  type: "text" | "single" | "multi";
  options?: { value: string; label: string }[];
  optional?: boolean;
}
interface Profile {
  questions: Question[];
  answers: Record<string, string | string[]>;
  next: string | null;
  completedAt: string | null;
  canEdit: boolean;
}

function Answer({
  q,
  value,
  onChange,
}: {
  q: Question;
  value: string | string[] | undefined;
  onChange: (v: string | string[]) => void;
}) {
  if (q.type === "text")
    return (
      <TextArea
        label="Your answer"
        hint={q.help}
        value={typeof value === "string" ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        rows={3}
      />
    );
  const chosen = Array.isArray(value) ? value : value ? [value] : [];
  return (
    <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
      <legend className="pb-sr">{q.prompt}</legend>
      {q.help && <p className="pb-muted">{q.help}</p>}
      {q.options?.map((o) =>
        q.type === "multi" ? (
          <Checkbox
            key={o.value}
            label={o.label}
            checked={chosen.includes(o.value)}
            onChange={(e) =>
              onChange(
                e.target.checked ? [...chosen, o.value] : chosen.filter((c) => c !== o.value),
              )
            }
          />
        ) : (
          <label key={o.value} className="pb-check">
            <input
              type="radio"
              name={q.id}
              value={o.value}
              checked={chosen[0] === o.value}
              onChange={() => onChange(o.value)}
              style={{ width: 22, height: 22, accentColor: "var(--pb-ink)" }}
            />
            <span>{o.label}</span>
          </label>
        ),
      )}
    </fieldset>
  );
}

/** What's set up and what the studio is still doing, including carrier registration for texting. */
function SetupChecklist({ profileDone }: { profileDone: boolean }) {
  const ws = useWs();
  const texting = ws.info.entitlements.modules.includes("sms") && ws.manage;
  const t = useApi<{ status: SmsStatus }>(texting ? `/api/ws/${ws.slug}/texting` : null);
  const items: { label: string; done: boolean; detail: string; href?: string }[] = [
    {
      label: "Operating Profile",
      done: profileDone,
      detail: profileDone ? "Answered." : "A few questions so your workspace uses your words.",
    },
  ];
  if (texting && t.data)
    items.push({
      label: "Texting registration",
      done: t.data.status.ready,
      detail: STAGE[t.data.status.stage].detail,
      href: `${ws.base}/texting`,
    });
  return (
    <section
      className="pb-card pb-stack d-teal"
      aria-labelledby="setup-h"
      style={{ marginTop: 24 }}
    >
      <h2 id="setup-h" style={{ margin: 0 }}>
        Setup checklist
      </h2>
      <ul className="pb-list pb-stack" style={{ padding: 0, margin: 0 }}>
        {items.map((i) => (
          <li key={i.label}>
            <p style={{ margin: 0 }}>
              <span className={`pb-badge${i.done ? "" : " pb-badge--warn"}`}>
                {i.done ? "Done" : "In progress"}
              </span>{" "}
              <strong>{i.href ? <Link href={i.href}>{i.label}</Link> : i.label}</strong>
            </p>
            <p className="pb-muted" style={{ margin: "4px 0 0" }}>
              {i.detail}
            </p>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Onboarding() {
  const ws = useWs();
  const { data: p, reload } = useApi<Profile>(`/api/orgs/${ws.slug}/profile`);
  const [current, setCurrent] = useState<string | null>(null);
  const [value, setValue] = useState<string | string[] | undefined>(undefined);
  const heading = useRef<HTMLHeadingElement>(null);
  const act = useAction();

  useEffect(() => {
    if (p && current === null) setCurrent(p.next ?? "summary");
  }, [p, current]);
  useEffect(() => {
    if (!p || !current || current === "summary") return;
    setValue(p.answers[current]);
    heading.current?.focus();
  }, [p, current]);

  if (!p || !current) return <p role="status">Loading…</p>;
  const qs = p.questions;
  const index = qs.findIndex((q) => q.id === current);
  const q = qs[index];

  if (!p.canEdit)
    return (
      <>
        <h1>Operating Profile</h1>
        <Alert kind="info">
          Your owner or manager fills in the Operating Profile for your team.
        </Alert>
      </>
    );

  if (current === "summary" || !q) {
    return (
      <>
        <h1 ref={heading} tabIndex={-1}>
          Your Operating Profile
        </h1>
        {p.completedAt ? (
          <Alert kind="success">
            Done. Your workspace now uses your words, like &ldquo;{ws.labels.contacts}&rdquo; and
            &ldquo;{ws.labels.items}&rdquo;.
          </Alert>
        ) : null}
        <ul className="pb-list pb-card" style={{ marginTop: 16 }}>
          {qs.map((x) => {
            const a = p.answers[x.id];
            const shown = Array.isArray(a)
              ? a.map((v) => x.options?.find((o) => o.value === v)?.label ?? v).join(", ")
              : (x.options?.find((o) => o.value === a)?.label ?? a);
            return (
              <li key={x.id}>
                <p style={{ margin: 0 }}>
                  <strong>{x.prompt}</strong>
                </p>
                <p className="pb-muted" style={{ margin: "4px 0" }}>
                  {shown || "Not answered yet"}
                </p>
                <button type="button" className="pb-link-button" onClick={() => setCurrent(x.id)}>
                  Change this answer<span className="pb-sr">: {x.prompt}</span>
                </button>
              </li>
            );
          })}
        </ul>
        <SetupChecklist profileDone={Boolean(p.completedAt)} />
        <p style={{ marginTop: 24 }}>
          <Link className="pb-button" href={ws.base}>
            Go to my home page
          </Link>
        </p>
      </>
    );
  }

  const save = async () => {
    const ok = await act.run(async () => {
      const r = await api<{ next: string | null; completed: boolean }>(
        `/api/orgs/${ws.slug}/profile/answers/${q.id}`,
        { method: "PUT", body: { value: value ?? (q.type === "multi" ? [] : "") } },
      );
      // Labels can change when the profile is finished: reload so every page uses them.
      if (r.completed) return window.location.reload();
      await reload();
      setCurrent(p.completedAt ? "summary" : (r.next ?? "summary"));
    });
    return ok;
  };

  return (
    <div style={{ maxWidth: 640 }}>
      <p className="pb-eyebrow">
        Question {index + 1} of {qs.length}
      </p>
      <form
        className="pb-stack"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <h1 ref={heading} tabIndex={-1}>
          {q.prompt}
        </h1>
        <Answer q={q} value={value} onChange={setValue} />
        <Messages error={act.error} done={null} />
        <div className="pb-row">
          <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
            {index === qs.length - 1 ? "Save and finish" : "Save and continue"}
          </button>
          {index > 0 && (
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => setCurrent(qs[index - 1]!.id)}
            >
              Back
            </button>
          )}
          <Link
            className="pb-link-button"
            href={ws.base}
            style={{ display: "inline-flex", alignItems: "center" }}
          >
            Finish later
          </Link>
        </div>
      </form>
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Onboarding />
    </WorkspacePage>
  );
}
