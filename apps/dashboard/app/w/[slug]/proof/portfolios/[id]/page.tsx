"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { EvidencePicker, EvidenceSummary, ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, Field, Messages, Select, TextArea, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import { PURPOSES, type Evidence, type Portfolio } from "@/lib/proof";

interface Data {
  portfolio: Portfolio;
  vault: Evidence[];
  canEdit: boolean;
}

function Editor({ id }: { id: string }) {
  const ws = useWs();
  const { data: o, error, allowed, base } = useProof();
  const url = `/api/ws/${ws.slug}/proof/portfolios/${id}`;
  const r = useApi<Data>(o?.modules.portfolios ? url : null);
  const act = useAction();
  const p = r.data?.portfolio;
  const [f, setF] = useState({ title: "", purpose: "funding", audience: "", summary: "" });
  const [ids, setIds] = useState<string[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const stamp = p?.updatedAt;
  useEffect(() => {
    if (!p) return;
    setF({ title: p.title, purpose: p.purpose, audience: p.audience, summary: p.summary });
    setIds(p.items.map((i) => i.evidence.id));
    setNotes(Object.fromEntries(p.items.map((i) => [i.evidence.id, i.note])));
    // Only when the saved portfolio changes.
  }, [stamp, p?.items.length]);
  const byId = new Map((r.data?.vault ?? []).map((e) => [e.id, e]));
  const move = (i: number, by: number) =>
    setIds((x) => {
      const y = [...x];
      const j = i + by;
      if (j < 0 || j >= y.length) return x;
      [y[i], y[j]] = [y[j]!, y[i]!];
      return y;
    });
  const save = () =>
    act.run(async () => {
      const d = await api<{ portfolio: Portfolio }>(url, {
        method: "PATCH",
        body: {
          ...f,
          evidenceIds: ids,
          notes: Object.fromEntries(ids.map((i) => [i, notes[i] ?? ""])),
        },
      });
      r.setData((x) => (x ? { ...x, portfolio: d.portfolio } : x));
    }, "Saved.");

  return (
    <ProofFrame overview={o} error={error} allowed={allowed}>
      {o && !o.modules.portfolios && (
        <Alert kind="info">Portfolios come with the Managed plan.</Alert>
      )}
      {r.error && (
        <Alert kind="error">
          {r.error.status === 404 ? "We couldn't find that portfolio." : r.error.message}
        </Alert>
      )}
      {p && r.data && (
        <>
          <p style={{ margin: 0 }}>
            <Link href={`${base}/portfolios`}>All portfolios</Link>
          </p>
          <h1 style={{ marginBottom: 4 }}>{p.title}</h1>
          <p className="pb-muted" style={{ marginTop: 0 }}>
            {p.purposeName}
            {p.audience && ` for ${p.audience}`}
          </p>
          <p>
            <a className="pb-button pb-button--accent" href={`${url}/pdf`} download>
              Download the PDF
            </a>
          </p>
          {r.data.canEdit ? (
            <div className="pb-split">
              <div className="pb-stack">
                <section className="pb-card pb-stack" aria-labelledby="h-about">
                  <h2 id="h-about" style={{ marginTop: 0 }}>
                    About this portfolio
                  </h2>
                  <Field
                    label="Name"
                    value={f.title}
                    onChange={(e) => setF({ ...f, title: e.target.value })}
                  />
                  <div className="pb-grid">
                    <Select
                      label="What it's for"
                      value={f.purpose}
                      onChange={(e) => setF({ ...f, purpose: e.target.value })}
                    >
                      {Object.entries(PURPOSES).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </Select>
                    <Field
                      label="Who will read it"
                      value={f.audience}
                      onChange={(e) => setF({ ...f, audience: e.target.value })}
                    />
                  </div>
                  <TextArea
                    label="Opening summary"
                    rows={4}
                    hint="A few sentences in your own words. It opens the PDF."
                    value={f.summary}
                    onChange={(e) => setF({ ...f, summary: e.target.value })}
                  />
                </section>
                <section aria-labelledby="h-order">
                  <h2 id="h-order">In this portfolio, in order</h2>
                  {ids.length ? (
                    <ol className="pb-list pb-stack">
                      {ids.map((eid, i) => {
                        const e = byId.get(eid);
                        if (!e) return null;
                        return (
                          <li key={eid} className="pb-card">
                            <EvidenceSummary e={e} />
                            <TextArea
                              label={`A note to the reader about “${e.title}”`}
                              rows={2}
                              value={notes[eid] ?? ""}
                              onChange={(ev) => setNotes({ ...notes, [eid]: ev.target.value })}
                            />
                            <div className="pb-row">
                              <button
                                type="button"
                                className="pb-button pb-button--quiet"
                                disabled={i === 0}
                                onClick={() => move(i, -1)}
                              >
                                Move “{e.title}” up
                              </button>
                              <button
                                type="button"
                                className="pb-button pb-button--quiet"
                                disabled={i === ids.length - 1}
                                onClick={() => move(i, 1)}
                              >
                                Move it down
                              </button>
                              <button
                                type="button"
                                className="pb-link-button"
                                onClick={() => setIds(ids.filter((x) => x !== eid))}
                              >
                                Take it out
                              </button>
                            </div>
                          </li>
                        );
                      })}
                    </ol>
                  ) : (
                    <p className="pb-muted">Choose evidence from your vault.</p>
                  )}
                </section>
                <Messages error={act.error} done={act.done} />
                <div>
                  <button
                    type="button"
                    className="pb-button pb-button--accent"
                    disabled={act.busy}
                    onClick={() => void save()}
                  >
                    Save the portfolio
                  </button>
                </div>
              </div>
              <aside className="pb-card">
                <EvidencePicker
                  legend="Choose from your vault"
                  evidence={r.data.vault}
                  selected={ids}
                  onChange={setIds}
                />
              </aside>
            </div>
          ) : (
            <>
              {p.summary && <p style={{ maxWidth: 680 }}>{p.summary}</p>}
              <ol className="pb-list pb-stack">
                {p.items.map((i) => (
                  <li key={i.id} className="pb-card">
                    <EvidenceSummary e={i.evidence} />
                    {i.note && <p style={{ margin: "8px 0 0" }}>{i.note}</p>}
                  </li>
                ))}
              </ol>
            </>
          )}
        </>
      )}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Editor id={id} />
    </WorkspacePage>
  );
}
