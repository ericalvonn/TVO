"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState, type FormEvent } from "react";
import { ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  EmptyState,
  Field,
  Messages,
  Select,
  TextArea,
  formatDay,
  useAction,
} from "@/components/ui";
import { api } from "@/lib/api";
import { APPLICATION_STATUS } from "@/lib/proof";

function NewApplication() {
  const ws = useWs();
  const router = useRouter();
  const act = useAction();
  const [f, setF] = useState({
    title: "",
    funder: "",
    kind: "grant",
    dueOn: "",
    requirements: "",
    questions: "",
  });
  const set = (k: keyof typeof f) => (v: string) => setF((x) => ({ ...x, [k]: v }));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await api<{ id: string }>(`/api/ws/${ws.slug}/proof/applications`, {
        body: { ...f, dueOn: f.dueOn || null },
      });
      router.push(`${ws.base}/proof/applications/${r.id}`);
    });
  };
  return (
    <form onSubmit={submit} className="pb-card pb-stack" noValidate aria-labelledby="new">
      <h2 id="new" style={{ marginTop: 0 }}>
        Start an application
      </h2>
      <Field
        label="Name"
        required
        value={f.title}
        onChange={(e) => set("title")(e.target.value)}
        hint="Like “Neighborhood Stability Grant 2027”."
      />
      <div className="pb-grid">
        <Field
          label="Funder or buyer"
          value={f.funder}
          onChange={(e) => set("funder")(e.target.value)}
        />
        <Select label="Kind" value={f.kind} onChange={(e) => set("kind")(e.target.value)}>
          <option value="grant">Grant</option>
          <option value="bid">Bid or proposal</option>
          <option value="other">Something else</option>
        </Select>
        <Field
          label="Due"
          type="date"
          value={f.dueOn}
          onChange={(e) => set("dueOn")(e.target.value)}
        />
      </div>
      <TextArea
        label="Their checklist"
        rows={5}
        value={f.requirements}
        onChange={(e) => set("requirements")(e.target.value)}
        hint="Paste what they ask you to attach, one item per line. Bullets and numbers are fine."
      />
      <TextArea
        label="Their questions"
        rows={5}
        value={f.questions}
        onChange={(e) => set("questions")(e.target.value)}
        hint="Paste the questions you need to answer, one per line."
      />
      <Messages error={act.error} done={null} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          {act.busy ? "Checking your vault…" : "Check it against my vault"}
        </button>
      </div>
    </form>
  );
}

function Applications() {
  const { data, error, allowed, base } = useProof();
  return (
    <ProofFrame overview={data} error={error} allowed={allowed}>
      <h1>Applications</h1>
      <p className="pb-muted" style={{ maxWidth: 680 }}>
        Grants, bids and other requests for proof. Each one shows what&apos;s ready, what&apos;s
        missing, and answers built from your vault.
      </p>
      {data && (
        <div className="pb-split" style={{ marginTop: 16 }}>
          <section aria-label="Your applications">
            {data.applications.length ? (
              <table className="pb-table pb-table--stack">
                <thead>
                  <tr>
                    <th scope="col">Application</th>
                    <th scope="col">Due</th>
                    <th scope="col">Answers approved</th>
                    <th scope="col">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {data.applications.map((a) => (
                    <tr key={a.id}>
                      <td>
                        <Link href={`${base}/applications/${a.id}`}>
                          <strong>{a.title}</strong>
                        </Link>
                        {a.funder && <div className="pb-muted">{a.funder}</div>}
                      </td>
                      <td data-label="Due">
                        {a.dueOn ? formatDay(a.dueOn) : "No date"}
                        {a.overdue && (
                          <span className="pb-badge pb-badge--warn" style={{ marginLeft: 6 }}>
                            Past due
                          </span>
                        )}
                      </td>
                      <td data-label="Answers approved">
                        {a.approved} of {a.questions}
                      </td>
                      <td data-label="Status">{APPLICATION_STATUS[a.status] ?? a.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <EmptyState title="No applications yet">
                Paste a funder&apos;s checklist and questions to get started.
              </EmptyState>
            )}
          </section>
          {data.canEdit && <NewApplication />}
        </div>
      )}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Applications />
    </WorkspacePage>
  );
}
