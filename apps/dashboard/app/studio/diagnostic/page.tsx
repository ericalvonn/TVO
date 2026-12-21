"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { Shell } from "@/components/Shell";
import { Alert, Field, Messages, Select, TextArea, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import { AREA_NAMES, BARRIER_NAMES } from "@/lib/roadmap";
import { SessionGate } from "@/lib/session";

interface Option {
  value: string;
  label: string;
  labelNonprofit?: string;
  score: number;
}
interface Q {
  id: string;
  position: number;
  area: string;
  barrier: string;
  prompt: string;
  promptNonprofit: string | null;
  help: string;
  options: Option[];
  active: boolean;
  version: number;
}

function QuestionForm({ q, onSaved }: { q: Q; onSaved: () => void }) {
  const [prompt, setPrompt] = useState(q.prompt);
  const [np, setNp] = useState(q.promptNonprofit ?? "");
  const [help, setHelp] = useState(q.help);
  const [options, setOptions] = useState(q.options);
  const act = useAction();
  const setOpt = (i: number, patch: Partial<Option>) =>
    setOptions((os) => os.map((o, j) => (j === i ? { ...o, ...patch } : o)));
  return (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void act.run(async () => {
          const r = await api<{ version: number }>(`/api/studio/diagnostic/questions/${q.id}`, {
            method: "PUT",
            body: {
              prompt,
              promptNonprofit: np || null,
              help,
              options: options.map((o) => ({
                ...o,
                labelNonprofit: o.labelNonprofit || undefined,
              })),
            },
          });
          onSaved();
          return `Saved as version ${r.version}. Results already taken keep the wording they answered.`;
        });
      }}
    >
      <Field
        label="Question"
        value={prompt}
        onChange={(e) => setPrompt(e.target.value)}
        maxLength={300}
        required
      />
      <Field
        label="Nonprofit wording (optional)"
        hint="Leave blank to use the same words."
        value={np}
        onChange={(e) => setNp(e.target.value)}
        maxLength={300}
      />
      <TextArea
        label="Help text"
        value={help}
        onChange={(e) => setHelp(e.target.value)}
        rows={2}
        maxLength={500}
      />
      <fieldset style={{ border: 0, padding: 0, margin: "0 0 16px" }}>
        <legend style={{ fontWeight: 700, marginBottom: 8 }}>Answers, weakest first</legend>
        {options.map((o, i) => (
          <div key={o.value} className="pb-grid" style={{ alignItems: "end", marginBottom: 8 }}>
            <Field
              label={`Answer ${i + 1}`}
              value={o.label}
              onChange={(e) => setOpt(i, { label: e.target.value })}
              maxLength={200}
            />
            <Field
              label={`Answer ${i + 1}, nonprofit wording`}
              value={o.labelNonprofit ?? ""}
              onChange={(e) => setOpt(i, { labelNonprofit: e.target.value })}
              maxLength={200}
            />
            <Select
              label={`Answer ${i + 1} score`}
              value={String(o.score)}
              onChange={(e) => setOpt(i, { score: Number(e.target.value) })}
            >
              {[0, 1, 2, 3].map((n) => (
                <option key={n} value={n}>
                  {n} of 3
                </option>
              ))}
            </Select>
          </div>
        ))}
      </fieldset>
      <button type="submit" className="pb-button" disabled={act.busy}>
        Save question {q.position}
      </button>
      <Messages error={act.error} done={act.done} />
    </form>
  );
}

function Questions() {
  const { data, error, reload } = useApi<{ questions: Q[] }>("/api/studio/diagnostic/questions");
  return (
    <Shell>
      <p>
        <Link href="/studio/leads">← Diagnostic leads</Link>
      </p>
      <p className="pb-eyebrow">Studio</p>
      <h1>Diagnostic questions</h1>
      <p className="pb-muted">
        Twelve questions across five areas. Change the wording any time; each change makes a new
        version, and past results keep the words people actually answered.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data?.questions.map((q) => (
        <details key={q.id} className="pb-card" style={{ marginBottom: 12 }}>
          <summary
            style={{ cursor: "pointer", minHeight: 44, display: "flex", alignItems: "center" }}
          >
            <span>
              <strong>
                {q.position}. {q.prompt}
              </strong>
              <br />
              <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
                {AREA_NAMES[q.area]} · {BARRIER_NAMES[q.barrier]} · version {q.version}
              </span>
            </span>
          </summary>
          <div style={{ marginTop: 12 }}>
            <QuestionForm q={q} onSaved={() => void reload()} />
          </div>
        </details>
      ))}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <Questions />
    </SessionGate>
  );
}
