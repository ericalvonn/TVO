"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState, type FormEvent } from "react";
import { ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  EmptyState,
  Field,
  Messages,
  Select,
  formatDay,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { PURPOSES, type PortfolioSummary } from "@/lib/proof";

function Portfolios() {
  const ws = useWs();
  const router = useRouter();
  const { data: o, error, allowed, base } = useProof();
  const list = useApi<{ portfolios: PortfolioSummary[]; canEdit: boolean }>(
    o?.modules.portfolios ? `/api/ws/${ws.slug}/proof/portfolios` : null,
  );
  const act = useAction();
  const [f, setF] = useState({ title: "", purpose: "funding", audience: "" });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await api<{ id: string }>(`/api/ws/${ws.slug}/proof/portfolios`, { body: f });
      router.push(`${base}/portfolios/${r.id}`);
    });
  };
  return (
    <ProofFrame overview={o} error={error} allowed={allowed}>
      <h1>Portfolios</h1>
      <p className="pb-muted" style={{ maxWidth: 680 }}>
        Choose the evidence a funder or buyer should see and download it as a PDF in your colors.
      </p>
      {o && !o.modules.portfolios && (
        <Alert kind="info">
          Portfolios with PDF export come with the Managed plan. Ask the studio about adding them.
        </Alert>
      )}
      {list.data && (
        <div className="pb-split" style={{ marginTop: 16 }}>
          <section aria-label="Your portfolios">
            {list.data.portfolios.length ? (
              <ul className="pb-list">
                {list.data.portfolios.map((p) => (
                  <li key={p.id}>
                    <Link href={`${base}/portfolios/${p.id}`}>
                      <strong>{p.title}</strong>
                    </Link>
                    <p className="pb-muted" style={{ margin: "4px 0 0" }}>
                      {p.purposeName}
                      {p.audience && ` for ${p.audience}`} · {p.items}{" "}
                      {p.items === 1 ? "item" : "items"} · changed {formatDay(p.updatedAt)}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="No portfolios yet">
                Start one for your next funder or buyer.
              </EmptyState>
            )}
          </section>
          {list.data.canEdit && (
            <form
              className="pb-card pb-stack"
              onSubmit={submit}
              noValidate
              aria-labelledby="h-newp"
            >
              <h2 id="h-newp" style={{ marginTop: 0 }}>
                Start a portfolio
              </h2>
              <Field
                label="Name"
                required
                value={f.title}
                onChange={(e) => setF({ ...f, title: e.target.value })}
              />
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
                hint="A funder, buyer or lender."
                value={f.audience}
                onChange={(e) => setF({ ...f, audience: e.target.value })}
              />
              <Messages error={act.error} done={null} />
              <div>
                <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
                  Start choosing evidence
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Portfolios />
    </WorkspacePage>
  );
}
