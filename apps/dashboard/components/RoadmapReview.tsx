"use client";

import { useState, type FormEvent } from "react";
import { EvidenceList } from "@/components/Roadmap";
import { Messages, Select, TextArea, Field, formatDate, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import {
  AREA_NAMES,
  BARRIER_NAMES,
  MODE_NAMES,
  STATUS_NAMES,
  type Diagnostic,
  type DraftState,
  type RoadmapItem,
} from "@/lib/roadmap";

interface Catalog {
  knowledge: { slug: string; title: string; area: string | null; active: boolean }[];
  pages: { href: string; label: string }[];
}

type Draft = {
  title: string;
  why: string;
  area: string;
  barrier: string;
  suggestedMode: string;
  knowledgeSlug: string;
  assistHref: string;
};

const blank: Draft = {
  title: "",
  why: "",
  area: "",
  barrier: "",
  suggestedMode: "guide",
  knowledgeSlug: "",
  assistHref: "",
};
const fromItem = (i: RoadmapItem): Draft => ({
  title: i.title,
  why: i.why,
  area: i.area ?? "",
  barrier: i.barrier ?? "",
  suggestedMode: i.suggestedMode,
  knowledgeSlug: i.knowledgeSlug ?? "",
  assistHref: i.assistHref ?? "",
});

function ItemForm({
  value,
  catalog,
  submitLabel,
  onSave,
  onCancel,
}: {
  value: Draft;
  catalog: Catalog | null;
  submitLabel: string;
  onSave: (d: Draft) => Promise<boolean>;
  onCancel?: () => void;
}) {
  const [d, setD] = useState(value);
  const set = (k: keyof Draft) => (e: { target: { value: string } }) =>
    setD((x) => ({ ...x, [k]: e.target.value }));
  return (
    <form
      noValidate
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void onSave(d).then((ok) => ok && value === blank && setD(blank));
      }}
    >
      <Field
        label="Step"
        hint="A short action, starting with a verb."
        value={d.title}
        onChange={set("title")}
        maxLength={160}
        required
      />
      <TextArea
        label="Why it matters"
        hint="Plain words, tied to what they told us."
        value={d.why}
        onChange={set("why")}
        rows={3}
        maxLength={1200}
        required
      />
      <div className="pb-grid">
        <Select label="Area" value={d.area} onChange={set("area")}>
          <option value="">None</option>
          {Object.entries(AREA_NAMES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Select label="What's in the way" value={d.barrier} onChange={set("barrier")}>
          <option value="">None</option>
          {Object.entries(BARRIER_NAMES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Select
          label="Suggested way to do it"
          value={d.suggestedMode}
          onChange={set("suggestedMode")}
        >
          {Object.entries(MODE_NAMES).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Select
          label="Guidance for Guide me"
          value={d.knowledgeSlug}
          onChange={set("knowledgeSlug")}
        >
          <option value="">None</option>
          {catalog?.knowledge
            .filter((k) => k.active)
            .map((k) => (
              <option key={k.slug} value={k.slug}>
                {k.title}
              </option>
            ))}
        </Select>
        <Select label="Page for Assist me" value={d.assistHref} onChange={set("assistHref")}>
          <option value="">None</option>
          {catalog?.pages.map((p) => (
            <option key={p.href} value={p.href}>
              {p.label}
            </option>
          ))}
        </Select>
      </div>
      <div className="pb-row">
        <button type="submit" className="pb-button">
          {submitLabel}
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

function body(d: Draft, evidence: RoadmapItem["evidence"] = []) {
  return {
    title: d.title,
    why: d.why,
    evidence,
    area: d.area || null,
    barrier: d.barrier || null,
    suggestedMode: d.suggestedMode,
    knowledgeSlug: d.knowledgeSlug || null,
    assistHref: d.assistHref || null,
  };
}

/**
 * The studio's review of a roadmap: drafts (by the model or the studio) are
 * edited, removed or approved. Nothing reaches the client until it's approved.
 */
export function RoadmapReview({
  items,
  drafting,
  target,
  onChanged,
}: {
  items: RoadmapItem[];
  drafting: DraftState;
  target: { leadId: string } | { orgSlug: string };
  onChanged: () => void;
}) {
  const { data: catalog } = useApi<Catalog>("/api/studio/knowledge");
  const [editing, setEditing] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const act = useAction();
  const drafts = items.filter((i) => i.status === "draft");
  const live = items.filter((i) => i.status !== "draft");
  const draftUrl =
    "leadId" in target
      ? `/api/studio/leads/${target.leadId}/draft`
      : `/api/studio/orgs/${target.orgSlug}/roadmap/draft`;

  const save = (fn: () => Promise<unknown>, msg: string) =>
    act.run(async () => {
      await fn();
      onChanged();
      return msg;
    });

  const card = (i: RoadmapItem) => (
    <li key={i.id}>
      {editing === i.id ? (
        <ItemForm
          value={fromItem(i)}
          catalog={catalog}
          submitLabel="Save this step"
          onCancel={() => setEditing(null)}
          onSave={(d) =>
            save(
              () =>
                api(`/api/studio/roadmap/${i.id}`, { method: "PUT", body: body(d, i.evidence) }),
              "Saved.",
            ).then((ok) => {
              if (ok) setEditing(null);
              return ok;
            })
          }
        />
      ) : (
        <>
          <div
            className="pb-row"
            style={{ justifyContent: "space-between", alignItems: "flex-start" }}
          >
            {i.status === "draft" ? (
              <label className="pb-check" style={{ padding: 0, fontWeight: 700 }}>
                <input
                  type="checkbox"
                  checked={picked.includes(i.id)}
                  onChange={(e) =>
                    setPicked((p) =>
                      e.target.checked ? [...p, i.id] : p.filter((x) => x !== i.id),
                    )
                  }
                />
                <span>{i.title}</span>
              </label>
            ) : (
              <h4 style={{ margin: 0 }}>{i.title}</h4>
            )}
            <span className={i.status === "draft" ? "pb-badge pb-badge--warn" : "pb-badge"}>
              {STATUS_NAMES[i.status]}
            </span>
          </div>
          <p className="pb-muted" style={{ margin: "4px 0" }}>
            {i.why}
          </p>
          <p className="pb-muted" style={{ fontSize: "0.875rem", margin: "0 0 4px" }}>
            {[
              i.areaName,
              i.barrier && BARRIER_NAMES[i.barrier],
              MODE_NAMES[i.suggestedMode],
              i.knowledgeSlug && `Guide: ${i.knowledgeSlug}`,
              i.assistHref && `Page: ${i.assistHref}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <p className="pb-muted" style={{ fontSize: "0.875rem", margin: 0 }}>
            {i.draftedBy === "ai"
              ? `Drafted by ${i.model === "test-drafter" ? "the test drafter" : "Claude"}`
              : "Written by the studio"}
            {i.createdAt ? ` · ${formatDate(i.createdAt)}` : ""}
          </p>
          {i.evidence.length ? (
            <EvidenceList evidence={i.evidence} />
          ) : (
            <p className="pb-muted" style={{ fontSize: "0.875rem" }}>
              No data cited. Say in &quot;Why it matters&quot; what this is based on.
            </p>
          )}
          <div className="pb-row">
            <button type="button" className="pb-link-button" onClick={() => setEditing(i.id)}>
              Edit {i.title}
            </button>
            {i.status === "draft" && (
              <button
                type="button"
                className="pb-link-button"
                onClick={() =>
                  void save(
                    () => api(`/api/studio/roadmap/${i.id}`, { method: "DELETE" }),
                    "Removed.",
                  )
                }
              >
                Remove {i.title}
              </button>
            )}
          </div>
        </>
      )}
    </li>
  );

  return (
    <div>
      <div className="pb-card pb-card--cream" style={{ marginBottom: 16 }}>
        {drafting.available ? (
          <>
            <p style={{ margin: "0 0 8px" }}>
              {drafting.pending
                ? "A new draft is being written. Refresh in a minute."
                : drafting.lastDraftedAt
                  ? `Last drafted ${formatDate(drafting.lastDraftedAt)}${drafting.by === "test" ? " by the test drafter (no AI key set)" : " by Claude"}.`
                  : "No draft yet."}
              {drafting.lastError ? ` The last try failed: ${drafting.lastError}` : ""}
            </p>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy || drafting.pending}
              onClick={() =>
                void save(
                  () => api(draftUrl, { body: {} }),
                  "Drafting. Machine drafts that haven't been approved will be replaced; your own steps stay.",
                )
              }
            >
              Draft it again
            </button>
          </>
        ) : (
          <p style={{ margin: 0 }}>
            Drafting is off on this server. Write the steps below by hand.
          </p>
        )}
      </div>
      <Messages error={act.error} done={act.done} />

      <h3>Waiting for review ({drafts.length})</h3>
      {drafts.length ? (
        <>
          <ul className="pb-list">{drafts.map(card)}</ul>
          <div className="pb-row" style={{ marginTop: 8 }}>
            <button
              type="button"
              className="pb-button pb-button--accent"
              disabled={act.busy || !picked.length}
              onClick={() =>
                void save(
                  () => api("/api/studio/roadmap/approve", { body: { ids: picked } }),
                  `${picked.length === 1 ? "Step" : "Steps"} approved. The client can see ${picked.length === 1 ? "it" : "them"} now.`,
                ).then((ok) => ok && setPicked([]))
              }
            >
              Approve {picked.length ? `${picked.length} selected` : "selected"}
            </button>
            <button
              type="button"
              className="pb-link-button"
              onClick={() => setPicked(drafts.map((d) => d.id))}
            >
              Select all drafts
            </button>
          </div>
        </>
      ) : (
        <p className="pb-muted">Nothing waiting.</p>
      )}

      <h3>Approved ({live.length})</h3>
      {live.length ? (
        <ul className="pb-list">{live.map(card)}</ul>
      ) : (
        <p className="pb-muted">Nothing approved yet.</p>
      )}

      {adding ? (
        <div className="pb-card" style={{ marginTop: 16 }}>
          <h3>Add a step</h3>
          <ItemForm
            value={blank}
            catalog={catalog}
            submitLabel="Add this step"
            onCancel={() => setAdding(false)}
            onSave={(d) =>
              save(
                () => api("/api/studio/roadmap", { body: { ...body(d), ...target } }),
                "Added as a draft.",
              ).then((ok) => {
                if (ok) setAdding(false);
                return ok;
              })
            }
          />
        </div>
      ) : (
        <button
          type="button"
          className="pb-button pb-button--quiet"
          style={{ marginTop: 16 }}
          onClick={() => setAdding(true)}
        >
          Add a step by hand
        </button>
      )}
    </div>
  );
}

export function DiagnosticAnswers({ d }: { d: Diagnostic }) {
  return (
    <>
      <p>
        <strong>{d.results.overall}%</strong> overall · start with {d.results.focus.name} · holding
        back most: {d.results.holdingBack.name.toLowerCase()} · taken {formatDate(d.takenAt)}
      </p>
      <table className="pb-table pb-table--stack">
        <thead>
          <tr>
            <th scope="col">Question</th>
            <th scope="col">Answer</th>
            <th scope="col">Score</th>
          </tr>
        </thead>
        <tbody>
          {d.answers.map((a, i) => (
            <tr key={i}>
              <td data-label="Question">
                {a.prompt}
                <br />
                <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
                  {AREA_NAMES[a.area]} · {BARRIER_NAMES[a.barrier]}
                </span>
              </td>
              <td data-label="Answer">{a.answer}</td>
              <td data-label="Score">
                {a.score} of {a.max}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
