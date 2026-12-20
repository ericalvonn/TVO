"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { Alert, Checkbox, Field, Messages, Select, TextArea, useAction } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { SessionGate } from "@/lib/session";

interface FieldDef {
  key: string;
  label: string;
  help: string;
  type: string;
  mapsTo: string | null;
  consentChannel: "email" | "sms" | null;
  required: boolean;
  options: string[];
  showIf: { field: string; equals: unknown } | null;
}
interface FormDef {
  title: string;
  intro: string;
  submitLabel: string;
  successMessage: string;
  status: "draft" | "published" | "archived";
  createsItem: boolean;
  fields: FieldDef[];
}

const TYPES: Record<string, string> = {
  text: "Short text",
  long_text: "Long text",
  email: "Email",
  phone: "Phone",
  number: "Number",
  date: "Date",
  select: "Pick one",
  multi_select: "Pick any",
  checkbox: "Yes/no box",
  consent: "Permission to contact",
};
const MAPS: Record<string, string> = {
  first_name: "First name",
  last_name: "Last name",
  organization_name: "Organization name",
  email: "Email",
  phone: "Phone",
  address_line1: "Street address",
  city: "City",
  region: "State",
  postal_code: "ZIP code",
  preferred_language: "Preferred language",
  item_title: "Case title",
  item_description: "Case details",
};

const blank = (n: number): FieldDef => ({
  key: `question_${n}`,
  label: "",
  help: "",
  type: "text",
  mapsTo: null,
  consentChannel: null,
  required: false,
  options: [],
  showIf: null,
});

function FieldEditor({
  f,
  i,
  all,
  onChange,
  onMove,
  onRemove,
}: {
  f: FieldDef;
  i: number;
  all: FieldDef[];
  onChange: (f: FieldDef) => void;
  onMove: (d: -1 | 1) => void;
  onRemove: () => void;
}) {
  const earlier = all
    .slice(0, i)
    .filter((x) => ["select", "checkbox", "multi_select"].includes(x.type));
  return (
    <li className="pb-card pb-stack" aria-label={`Question ${i + 1}: ${f.label || "untitled"}`}>
      <div className="pb-row" style={{ justifyContent: "space-between" }}>
        <strong>Question {i + 1}</strong>
        <div className="pb-row" style={{ gap: 4 }}>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            onClick={() => onMove(-1)}
            disabled={i === 0}
          >
            Move up<span className="pb-sr"> question {i + 1}</span>
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            onClick={() => onMove(1)}
            disabled={i === all.length - 1}
          >
            Move down<span className="pb-sr"> question {i + 1}</span>
          </button>
          <button type="button" className="pb-button pb-button--danger" onClick={onRemove}>
            Remove<span className="pb-sr"> question {i + 1}</span>
          </button>
        </div>
      </div>
      <div className="pb-grid">
        <Field
          label="Question"
          value={f.label}
          onChange={(e) => onChange({ ...f, label: e.target.value })}
        />
        <Field
          label="Key"
          hint="Lowercase, used in exports"
          value={f.key}
          onChange={(e) => onChange({ ...f, key: e.target.value })}
        />
        <Select
          label="Kind of answer"
          value={f.type}
          onChange={(e) =>
            onChange({
              ...f,
              type: e.target.value,
              consentChannel: e.target.value === "consent" ? (f.consentChannel ?? "email") : null,
              mapsTo: e.target.value === "consent" ? null : f.mapsTo,
            })
          }
        >
          {Object.entries(TYPES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        {f.type === "consent" ? (
          <Select
            label="Permission for"
            value={f.consentChannel ?? "email"}
            onChange={(e) => onChange({ ...f, consentChannel: e.target.value as "email" | "sms" })}
          >
            <option value="email">Email</option>
            <option value="sms">Text messages</option>
          </Select>
        ) : (
          <Select
            label="Fills in"
            value={f.mapsTo ?? ""}
            onChange={(e) => onChange({ ...f, mapsTo: e.target.value || null })}
          >
            <option value="">Nothing (kept with the answers)</option>
            {Object.entries(MAPS).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        )}
      </div>
      <Field
        label="Help text (optional)"
        value={f.help}
        onChange={(e) => onChange({ ...f, help: e.target.value })}
      />
      {["select", "multi_select"].includes(f.type) && (
        <TextArea
          label="Choices"
          hint="One per line"
          rows={4}
          value={f.options.join("\n")}
          onChange={(e) => onChange({ ...f, options: e.target.value.split("\n") })}
        />
      )}
      {f.type === "consent" && (
        <p className="pb-muted" style={{ margin: 0 }}>
          The question text is the exact wording we store as their permission. Write it plainly,
          like &ldquo;Yes, you may text me about my request. Message rates may apply.&rdquo;
        </p>
      )}
      <Checkbox
        label="They must answer this"
        checked={f.required}
        onChange={(e) => onChange({ ...f, required: e.target.checked })}
      />
      {earlier.length > 0 && (
        <div className="pb-grid">
          <Select
            label="Only ask when"
            value={f.showIf?.field ?? ""}
            onChange={(e) =>
              onChange({
                ...f,
                showIf: e.target.value ? { field: e.target.value, equals: "" } : null,
              })
            }
          >
            <option value="">Always ask</option>
            {earlier.map((x) => (
              <option key={x.key} value={x.key}>
                {x.label || x.key}
              </option>
            ))}
          </Select>
          {f.showIf && (
            <Field
              label="…is answered with"
              hint="For a yes/no box, type true"
              value={String(f.showIf.equals ?? "")}
              onChange={(e) =>
                onChange({
                  ...f,
                  showIf: {
                    field: f.showIf!.field,
                    equals: e.target.value === "true" ? true : e.target.value,
                  },
                })
              }
            />
          )}
        </div>
      )}
    </li>
  );
}

function Builder({ slug, form }: { slug: string; form: string }) {
  const router = useRouter();
  const isNew = form === "new";
  const [newSlug, setNewSlug] = useState("");
  const [def, setDef] = useState<FormDef | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const act = useAction();

  useEffect(() => {
    if (isNew) {
      setDef({
        title: "",
        intro: "",
        submitLabel: "Send my request",
        successMessage: "Thanks. We have your request and will be in touch.",
        status: "draft",
        createsItem: true,
        fields: [
          {
            ...blank(1),
            key: "first_name",
            label: "First name",
            mapsTo: "first_name",
            required: true,
          },
          { ...blank(2), key: "email", label: "Email", type: "email", mapsTo: "email" },
        ],
      });
      return;
    }
    api<FormDef & { canEdit: boolean }>(`/api/orgs/${slug}/forms/${form}`).then(setDef, (e) =>
      setLoadError(
        e instanceof ApiFailure && e.code === "support_required"
          ? "Open support access for this organization first."
          : e.message,
      ),
    );
  }, [slug, form, isNew]);

  if (loadError) return <Alert kind="error">{loadError}</Alert>;
  if (!def) return <p role="status">Loading…</p>;
  const setField = (i: number, f: FieldDef) =>
    setDef({ ...def, fields: def.fields.map((x, j) => (j === i ? f : x)) });
  const move = (i: number, d: -1 | 1) => {
    const fields = [...def.fields];
    [fields[i], fields[i + d]] = [fields[i + d]!, fields[i]!];
    setDef({ ...def, fields });
  };
  const target = isNew ? newSlug : form;

  return (
    <form
      className="pb-stack"
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          await api(`/api/orgs/${slug}/forms/${target}`, {
            method: "PUT",
            body: {
              ...def,
              fields: def.fields.map((f) => ({
                ...f,
                options: f.options.map((o) => o.trim()).filter(Boolean),
              })),
            },
          });
          if (isNew) router.replace(`/studio/orgs/${slug}/forms/${target}`);
        }, "Saved. Changes show on their website right away.");
      }}
    >
      <h1>{isNew ? "New form" : def.title}</h1>
      <p className="pb-muted">
        Ask only what the organization will use. Questions about Social Security, bank or card
        numbers are refused.
      </p>
      <div className="pb-grid">
        {isNew && (
          <Field
            label="Web address name"
            hint="Lowercase and dashes, like volunteer-sign-up"
            value={newSlug}
            onChange={(e) => setNewSlug(e.target.value)}
          />
        )}
        <Field
          label="Title"
          value={def.title}
          onChange={(e) => setDef({ ...def, title: e.target.value })}
        />
        <Field
          label="Button text"
          hint='Say what happens, like "Send my request". Never "Submit".'
          value={def.submitLabel}
          onChange={(e) => setDef({ ...def, submitLabel: e.target.value })}
        />
        <Select
          label="Status"
          value={def.status}
          onChange={(e) => setDef({ ...def, status: e.target.value as FormDef["status"] })}
        >
          <option value="draft">Draft (not on their site)</option>
          <option value="published">Published</option>
          <option value="archived">Archived</option>
        </Select>
      </div>
      <TextArea
        label="Introduction"
        value={def.intro}
        onChange={(e) => setDef({ ...def, intro: e.target.value })}
        rows={2}
      />
      <TextArea
        label="Thank-you message"
        value={def.successMessage}
        onChange={(e) => setDef({ ...def, successMessage: e.target.value })}
        rows={2}
      />
      <Checkbox
        label="Each response opens a new case"
        checked={def.createsItem}
        onChange={(e) => setDef({ ...def, createsItem: e.target.checked })}
      />
      <h2>Questions</h2>
      <ol className="pb-list pb-stack" style={{ padding: 0 }}>
        {def.fields.map((f, i) => (
          <FieldEditor
            key={i}
            f={f}
            i={i}
            all={def.fields}
            onChange={(x) => setField(i, x)}
            onMove={(d) => move(i, d)}
            onRemove={() => setDef({ ...def, fields: def.fields.filter((_, j) => j !== i) })}
          />
        ))}
      </ol>
      <div>
        <button
          type="button"
          className="pb-button pb-button--quiet"
          onClick={() => setDef({ ...def, fields: [...def.fields, blank(def.fields.length + 1)] })}
        >
          Add a question
        </button>
      </div>
      <div aria-live="polite">
        <Messages error={act.error} done={act.done} />
      </div>
      <div className="pb-row">
        <button
          type="submit"
          className="pb-button pb-button--accent"
          disabled={act.busy || (isNew && !newSlug)}
        >
          Save form
        </button>
        <Link href={`/studio/orgs/${slug}`}>Back to the organization</Link>
      </div>
    </form>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; form: string }> }) {
  const { slug, form } = use(params);
  return (
    <SessionGate>
      <Shell>
        <Builder slug={slug} form={form} />
      </Shell>
    </SessionGate>
  );
}
