"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { EvidencePicker, ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Field,
  Messages,
  Select,
  TextArea,
  formatDay,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import {
  APPLICATION_STATUS,
  REQUIREMENT_STATUS,
  type Answer,
  type ApplicationDetail,
  type Evidence,
  type Requirement,
  type Statement,
} from "@/lib/proof";

type Setter = (d: ApplicationDetail) => void;

const TIPS = [
  "Answer the question they asked in your first sentence.",
  "Use one number from your vault for each claim, with the period it covers.",
  "Add a short quote from someone you served, if it fits.",
  "Say what you'll do next and how you'll know it worked.",
  "Every sentence needs a source from your vault before you can approve it.",
];

function RequirementRow({
  r,
  d,
  onData,
}: {
  r: Requirement;
  d: ApplicationDetail;
  onData: Setter;
}) {
  const ws = useWs();
  const act = useAction();
  const [ids, setIds] = useState(r.evidenceIds);
  const [open, setOpen] = useState(false);
  const byId = new Map(d.evidence.map((e) => [e.id, e]));
  const st = REQUIREMENT_STATUS[r.status];
  const save = (body: Record<string, unknown>, msg?: string) =>
    act.run(async () => {
      onData(
        await api<ApplicationDetail>(`/api/ws/${ws.slug}/proof/requirements/${r.id}`, {
          method: "PATCH",
          body,
        }),
      );
      setOpen(false);
    }, msg);
  return (
    <li className="pb-card">
      <p className="pb-row" style={{ justifyContent: "space-between", margin: 0 }}>
        <strong>{r.text}</strong>
        <span className={st.cls}>{st.label}</span>
      </p>
      {r.evidenceIds.length > 0 && (
        <p className="pb-muted" style={{ margin: "4px 0 0" }}>
          Using:{" "}
          {r.evidenceIds
            .map((i) => byId.get(i))
            .filter((e): e is Evidence => !!e)
            .map((e) => `${e.title}${e.expiresOn ? ` (expires ${formatDay(e.expiresOn)})` : ""}`)
            .join("; ")}
        </p>
      )}
      {r.status === "expiring" && (
        <p className="pb-muted" style={{ margin: "4px 0 0" }}>
          This expires before the application is due. Add the renewed copy to your vault.
        </p>
      )}
      {d.canEdit && r.status === "missing" && r.suggestions.length > 0 && (
        <div className="pb-row" style={{ marginTop: 8 }}>
          {r.suggestions.slice(0, 2).map((sid) => (
            <button
              key={sid}
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy}
              onClick={() => void save({ evidenceIds: [...r.evidenceIds, sid] })}
            >
              Use “{byId.get(sid)?.title}”
            </button>
          ))}
        </div>
      )}
      {d.canEdit && r.status === "missing" && !r.suggestions.length && (
        <p className="pb-muted" style={{ margin: "4px 0 0" }}>
          Nothing in your vault matches yet.{" "}
          <Link href={`${ws.base}/proof/vault`}>Add it to the vault</Link>, then choose it here.
        </p>
      )}
      {d.canEdit && (
        <div style={{ marginTop: 8 }}>
          {open ? (
            <div className="pb-stack">
              <EvidencePicker
                legend={`Evidence for “${r.text}”`}
                evidence={d.evidence}
                selected={ids}
                suggestions={r.suggestions}
                onChange={setIds}
              />
              <div className="pb-row">
                <button
                  type="button"
                  className="pb-button"
                  disabled={act.busy}
                  onClick={() => void save({ evidenceIds: ids })}
                >
                  Save evidence
                </button>
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  onClick={() => setOpen(false)}
                >
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="pb-row">
              <button
                type="button"
                className="pb-link-button"
                onClick={() => {
                  setIds(r.evidenceIds);
                  setOpen(true);
                }}
              >
                Choose evidence
              </button>
              <button
                type="button"
                className="pb-link-button"
                disabled={act.busy}
                onClick={() => void save({ notApplicable: !r.notApplicable })}
              >
                {r.notApplicable ? "We need this after all" : "Not needed for us"}
              </button>
            </div>
          )}
        </div>
      )}
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

function Sources({
  ids,
  n,
  byId,
}: {
  ids: string[];
  n: Map<string, number>;
  byId: Map<string, Evidence>;
}) {
  if (!ids.length) return <span className="pb-badge pb-badge--sensitive">No source</span>;
  return (
    <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
      {ids.map((i) => (
        <span key={i} title={byId.get(i)?.title} style={{ marginRight: 6 }}>
          [{n.get(i)}] {byId.get(i)?.title ?? "Archived item"}
        </span>
      ))}
    </span>
  );
}

function AnswerCard({ a, d, onData }: { a: Answer; d: ApplicationDetail; onData: Setter }) {
  const ws = useWs();
  const act = useAction();
  const [guide, setGuide] = useState(a.mode === "guide");
  const [rows, setRows] = useState<Statement[]>(a.statements);
  const [dirty, setDirty] = useState(false);
  const key = JSON.stringify(a.statements);
  useEffect(() => {
    setRows(JSON.parse(key) as Statement[]);
    setDirty(false);
  }, [key]);
  const byId = new Map(d.evidence.map((e) => [e.id, e]));
  const num = new Map<string, number>();
  for (const s of rows) for (const i of s.evidenceIds) if (!num.has(i)) num.set(i, num.size + 1);
  const url = `/api/ws/${ws.slug}/proof/responses/${a.id}`;
  const call = (path: string, init: { method?: string; body?: unknown }, msg?: string) =>
    act.run(async () => onData(await api<ApplicationDetail>(`${url}${path}`, init)), msg);
  const editable = d.canEdit && a.status === "draft" && a.mode !== "handle";
  const pending = !!a.drafting?.pending;
  const words = rows.reduce(
    (n, s) => n + (s.text.trim() ? s.text.trim().split(/\s+/).length : 0),
    0,
  );
  const uncited = rows.filter((s) => s.text.trim() && !s.evidenceIds.length).length;
  const update = (i: number, s: Partial<Statement>) => {
    setRows((r) => r.map((x, j) => (j === i ? { ...x, ...s } : x)));
    setDirty(true);
  };
  const cleaned = () =>
    rows
      .filter((s) => s.text.trim())
      .map((s) => ({ text: s.text.trim(), evidenceIds: s.evidenceIds }));
  const hId = `q-${a.id}`;

  return (
    <li className="pb-card" aria-labelledby={hId}>
      <p className="pb-row" style={{ gap: 6, margin: "0 0 4px" }}>
        {a.status === "approved" ? (
          <span className="pb-badge pb-badge--shared">
            Approved{a.approvedBy ? ` by ${a.approvedBy}` : ""}
          </span>
        ) : (
          <span className="pb-badge">Draft</span>
        )}
        {a.mode === "handle" && <span className="pb-badge">The studio is writing this</span>}
        {a.draftedBy === "ai" && a.status === "draft" && (
          <span className="pb-badge">Drafted from your vault</span>
        )}
      </p>
      <h3 id={hId} style={{ margin: "0 0 4px" }}>
        {a.position}. {a.question}
      </h3>
      <p className="pb-muted" style={{ margin: "0 0 8px" }} aria-live="polite">
        {words} words{a.wordLimit ? ` of ${a.wordLimit}` : ""}
        {a.wordLimit && words > a.wordLimit && (
          <span className="pb-badge pb-badge--warn" style={{ marginLeft: 6 }}>
            Over the limit
          </span>
        )}
        {uncited > 0 &&
          ` · ${uncited} ${uncited === 1 ? "sentence needs" : "sentences need"} a source`}
      </p>

      {editable && (
        <div className="pb-row" role="group" aria-label={`How to answer question ${a.position}`}>
          <button
            type="button"
            className={guide ? "pb-button" : "pb-button pb-button--quiet"}
            aria-expanded={guide}
            aria-controls={`${hId}-guide`}
            onClick={() => {
              setGuide((g) => !g);
              if (!guide)
                void api(url, { method: "PATCH", body: { mode: "guide" } }).catch(() => undefined);
            }}
          >
            Guide me
          </button>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            disabled={act.busy || pending || !d.drafting}
            onClick={() =>
              void call(
                "/draft",
                { method: "POST" },
                rows.length
                  ? "Drafting a fresh answer from your vault. Your current one is replaced when it's ready."
                  : undefined,
              )
            }
          >
            {pending ? "Drafting…" : "Assist me"}
          </button>
        </div>
      )}
      {editable && !d.drafting && (
        <p className="pb-muted" style={{ fontSize: "0.875rem" }}>
          Drafting is turned off right now. Guide me still works.
        </p>
      )}
      {pending && (
        <Alert kind="info">
          Drafting from your vault. Each sentence will cite what it&apos;s based on.
        </Alert>
      )}
      {a.drafting?.lastError && !pending && <Alert kind="error">{a.drafting.lastError}</Alert>}
      {a.draftNote && a.status === "draft" && (
        <Alert kind="info">
          <strong>Note from the draft:</strong> {a.draftNote}
        </Alert>
      )}
      {guide && editable && (
        <div id={`${hId}-guide`} className="pb-card pb-card--cream" style={{ margin: "8px 0" }}>
          <h4 style={{ marginTop: 0 }}>How to answer this well</h4>
          <ul>
            {TIPS.map((t) => (
              <li key={t}>{t}</li>
            ))}
          </ul>
          {a.suggestions.length > 0 && (
            <>
              <p style={{ margin: "8px 0 4px" }}>
                <strong>From your vault, this may help:</strong>
              </p>
              <ul className="pb-list">
                {a.suggestions.map((sid) => {
                  const e = byId.get(sid);
                  if (!e) return null;
                  return (
                    <li key={sid} className="pb-row" style={{ justifyContent: "space-between" }}>
                      <span>
                        {e.title}
                        {e.figure && `: ${e.figure}`}
                        {e.when && <span className="pb-muted"> ({e.when})</span>}
                      </span>
                      <button
                        type="button"
                        className="pb-link-button"
                        onClick={() => {
                          setRows((r) => [...r, { text: "", evidenceIds: [sid] }]);
                          setDirty(true);
                        }}
                      >
                        Write a sentence from “{e.title}”
                      </button>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
        </div>
      )}

      {editable ? (
        <div className="pb-stack" style={{ marginTop: 8 }}>
          {rows.map((s, i) => (
            <div key={i} className="pb-card" style={{ padding: 12 }}>
              <TextArea
                label={`Sentence ${i + 1}`}
                rows={2}
                value={s.text}
                onChange={(e) => update(i, { text: e.target.value })}
              />
              <p style={{ margin: "4px 0" }}>
                <Sources ids={s.evidenceIds} n={num} byId={byId} />
              </p>
              <details>
                <summary
                  className="pb-link-button"
                  style={{ display: "inline-flex", alignItems: "center" }}
                >
                  Choose sources for sentence {i + 1}
                </summary>
                <EvidencePicker
                  legend={`Sources for sentence ${i + 1}`}
                  evidence={d.evidence}
                  selected={s.evidenceIds}
                  suggestions={a.suggestions}
                  onChange={(ids) => update(i, { evidenceIds: ids.slice(0, 8) })}
                />
              </details>
              <button
                type="button"
                className="pb-link-button"
                onClick={() => {
                  setRows((r) => r.filter((_, j) => j !== i));
                  setDirty(true);
                }}
              >
                Remove sentence {i + 1}
              </button>
            </div>
          ))}
          <div className="pb-row">
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => {
                setRows((r) => [...r, { text: "", evidenceIds: [] }]);
                setDirty(true);
              }}
            >
              Add a sentence
            </button>
            {dirty && (
              <button
                type="button"
                className="pb-button"
                disabled={act.busy}
                onClick={() =>
                  void call("", { method: "PATCH", body: { statements: cleaned() } }, "Saved.")
                }
              >
                Save this answer
              </button>
            )}
            {d.canApprove && !dirty && rows.length > 0 && (
              <button
                type="button"
                className="pb-button pb-button--accent"
                disabled={act.busy || uncited > 0}
                aria-describedby={uncited ? `${hId}-why` : undefined}
                onClick={() => void call("/approve", { method: "POST" }, "Approved.")}
              >
                Approve this answer
              </button>
            )}
          </div>
          {d.canApprove && uncited > 0 && !dirty && (
            <p id={`${hId}-why`} className="pb-muted" style={{ margin: 0 }}>
              Give every sentence a source, or remove it, before you approve.
            </p>
          )}
          {!d.canApprove && rows.length > 0 && !dirty && (
            <p className="pb-muted" style={{ margin: 0 }}>
              An owner or manager approves answers.
            </p>
          )}
        </div>
      ) : (
        <div style={{ marginTop: 8 }}>
          {a.statements.length ? (
            a.statements.map((s, i) => (
              <p key={i} style={{ margin: "0 0 6px" }}>
                {s.text}{" "}
                <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
                  {s.evidenceIds.map((x) => `[${num.get(x)}]`).join("")}
                </span>
              </p>
            ))
          ) : (
            <p className="pb-muted">No answer yet.</p>
          )}
          {a.statements.length > 0 && (
            <details>
              <summary
                className="pb-link-button"
                style={{ display: "inline-flex", alignItems: "center" }}
              >
                Sources for question {a.position}
              </summary>
              <ol>
                {[...num.entries()].map(([i]) => (
                  <li key={i}>
                    {byId.get(i)?.title ?? "Archived item"}
                    {byId.get(i)?.source && (
                      <span className="pb-muted"> · {byId.get(i)!.source}</span>
                    )}
                  </li>
                ))}
              </ol>
            </details>
          )}
          {d.canEdit && a.status === "approved" && (
            <button
              type="button"
              className="pb-link-button"
              disabled={act.busy}
              onClick={() => void call("/reopen", { method: "POST" }, "Back to draft.")}
            >
              Reopen to change it
            </button>
          )}
        </div>
      )}
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

function AddLines({
  label,
  hint,
  cta,
  path,
  onData,
  extra,
}: {
  label: string;
  hint: string;
  cta: string;
  path: string;
  onData: Setter;
  extra?: boolean;
}) {
  const act = useAction();
  const [text, setText] = useState("");
  const [limit, setLimit] = useState("");
  return (
    <form
      className="pb-stack"
      noValidate
      onSubmit={(e) => {
        e.preventDefault();
        void act.run(async () => {
          const body = extra
            ? { question: text, wordLimit: limit ? Number(limit) : null }
            : { text };
          onData(await api<ApplicationDetail>(path, { body }));
          setText("");
          setLimit("");
        });
      }}
    >
      <TextArea
        label={label}
        hint={hint}
        rows={3}
        value={text}
        onChange={(e) => setText(e.target.value)}
      />
      {extra && (
        <Field
          label="Word limit, if any"
          inputMode="numeric"
          value={limit}
          onChange={(e) => setLimit(e.target.value.replace(/\D/g, ""))}
        />
      )}
      <Messages error={act.error} done={null} />
      <div>
        <button
          type="submit"
          className="pb-button pb-button--quiet"
          disabled={act.busy || !text.trim()}
        >
          {cta}
        </button>
      </div>
    </form>
  );
}

function Application({ id }: { id: string }) {
  const ws = useWs();
  const { data: o, error, allowed, base } = useProof();
  const r = useApi<ApplicationDetail>(
    o?.modules.vault ? `/api/ws/${ws.slug}/proof/applications/${id}` : null,
  );
  const act = useAction();
  const d = r.data;
  const pending = d?.responses.some((x) => x.drafting?.pending);
  const { reload } = r;
  useEffect(() => {
    if (!pending) return;
    const t = setTimeout(() => void reload(), 2000);
    return () => clearTimeout(t);
  }, [pending, d, reload]);
  const appUrl = `/api/ws/${ws.slug}/proof/applications/${id}`;

  return (
    <ProofFrame overview={o} error={error} allowed={allowed}>
      {r.error && (
        <Alert kind="error">
          {r.error.status === 404 ? "We couldn't find that application." : r.error.message}
        </Alert>
      )}
      {d && (
        <>
          <p style={{ margin: 0 }}>
            <Link href={`${base}/applications`}>All applications</Link>
          </p>
          <h1 style={{ marginBottom: 4 }}>{d.application.title}</h1>
          <p className="pb-muted" style={{ marginTop: 0 }}>
            {[
              d.application.funder,
              d.application.dueOn && `due ${formatDay(d.application.dueOn)}`,
              APPLICATION_STATUS[d.application.status],
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
          <div className="pb-row" style={{ marginBottom: 16 }}>
            <span className="pb-badge">
              {d.summary.ready} of {d.summary.total} items ready
            </span>
            <span className="pb-badge">
              {d.summary.approved} of {d.summary.questions} answers approved
            </span>
            {d.summary.approved > 0 && (
              <a className="pb-button pb-button--quiet" href={`${appUrl}/pdf`} download>
                Download approved answers (PDF)
              </a>
            )}
          </div>
          <div className="pb-split">
            <div className="pb-stack">
              <section aria-labelledby="h-answers">
                <h2 id="h-answers">Your answers</h2>
                <p className="pb-muted">
                  For each question: <strong>Guide me</strong> shows how to answer and what in your
                  vault fits. <strong>Assist me</strong> drafts an answer only from your vault,
                  citing a source for every sentence. Nothing leaves draft until an owner or manager
                  approves it.
                </p>
                {d.responses.length ? (
                  <ol className="pb-list pb-stack">
                    {d.responses.map((a) => (
                      <AnswerCard key={a.id} a={a} d={d} onData={r.setData} />
                    ))}
                  </ol>
                ) : (
                  <p className="pb-muted">No questions yet.</p>
                )}
                {d.canEdit && (
                  <div className="pb-card" style={{ marginTop: 16 }}>
                    <AddLines
                      label="Add questions"
                      hint="One per line."
                      cta="Add these questions"
                      path={`${appUrl}/responses`}
                      onData={r.setData}
                      extra
                    />
                  </div>
                )}
              </section>
            </div>
            <aside className="pb-stack">
              <section aria-labelledby="h-reqs">
                <h2 id="h-reqs">What they ask for</h2>
                {d.requirements.length ? (
                  <ul className="pb-list pb-stack">
                    {d.requirements.map((q) => (
                      <RequirementRow
                        key={q.id + q.evidenceIds.join()}
                        r={q}
                        d={d}
                        onData={r.setData}
                      />
                    ))}
                  </ul>
                ) : (
                  <p className="pb-muted">No checklist yet.</p>
                )}
                {d.canEdit && (
                  <div className="pb-card" style={{ marginTop: 16 }}>
                    <AddLines
                      label="Add checklist items"
                      hint="Paste one item per line."
                      cta="Add to the checklist"
                      path={`${appUrl}/requirements`}
                      onData={r.setData}
                    />
                  </div>
                )}
              </section>
              <section className="pb-card pb-card--cream" aria-labelledby="h-handle">
                <h2 id="h-handle">Handle it for me</h2>
                {d.application.handled ? (
                  <p>
                    <span className="pb-badge">With the studio</span>{" "}
                    <Link href={`${ws.base}/studio-work`}>See studio work</Link>
                  </p>
                ) : d.canHandle ? (
                  <>
                    <p className="pb-muted">
                      The studio writes every answer from your vault. You still approve each one.
                      One application each quarter is included in your plan.
                    </p>
                    <button
                      type="button"
                      className="pb-button"
                      disabled={act.busy}
                      onClick={() =>
                        void act.run(async () => {
                          const x = await api<ApplicationDetail & { included: boolean }>(
                            `${appUrl}/handle`,
                            { method: "POST" },
                          );
                          r.setData(x);
                          return x.included
                            ? "Sent to the studio. This one is included in your plan."
                            : "Sent to the studio. They'll tell you the time it needs before they start.";
                        })
                      }
                    >
                      Ask the studio to write it
                    </button>
                  </>
                ) : (
                  <p className="pb-muted">
                    {o?.modules.handle
                      ? "Owners and managers can ask the studio to write the answers."
                      : "Having the studio write your answers comes with the Managed plan."}
                  </p>
                )}
                <Messages error={act.error} done={act.done} />
              </section>
              {d.canEdit && (
                <section className="pb-card" aria-labelledby="h-status">
                  <h2 id="h-status">Status</h2>
                  <Select
                    label="Where this application stands"
                    value={d.application.status}
                    onChange={(e) =>
                      void act.run(async () => {
                        await api(appUrl, { method: "PATCH", body: { status: e.target.value } });
                        await r.reload();
                      }, "Updated.")
                    }
                  >
                    {Object.entries(APPLICATION_STATUS).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </Select>
                </section>
              )}
            </aside>
          </div>
        </>
      )}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Application id={id} />
    </WorkspacePage>
  );
}
