"use client";

import Link from "next/link";
import { use } from "react";
import { ProofFrame, useProof } from "@/components/Proof";
import { WorkspacePage } from "@/components/Workspace";
import { EmptyState, formatDay } from "@/components/ui";
import { APPLICATION_STATUS } from "@/lib/proof";

function Overview() {
  const { data, error, allowed, base } = useProof();
  const open = data?.applications.filter((a) => a.status === "open") ?? [];
  return (
    <ProofFrame overview={data} error={error} allowed={allowed}>
      <h1>The Proof Room</h1>
      <p className="pb-muted" style={{ maxWidth: 680 }}>
        Your results, documents and stories in one place, ready for grants, bids and lenders.
        Figures counted from your workspace show how they were counted, and every answer you send
        cites where it came from.
      </p>
      {data && (
        <div className="pb-split" style={{ marginTop: 24 }}>
          <div className="pb-stack">
            {data.modules.vault && (
              <section aria-labelledby="h-apps">
                <div className="pb-row" style={{ justifyContent: "space-between" }}>
                  <h2 id="h-apps">Open applications</h2>
                  <Link href={`${base}/applications`}>See all applications</Link>
                </div>
                {open.length ? (
                  <ul className="pb-list">
                    {open.map((a) => (
                      <li key={a.id}>
                        <Link href={`${base}/applications/${a.id}`}>
                          <strong>{a.title}</strong>
                        </Link>
                        {a.funder && <span className="pb-muted"> · {a.funder}</span>}
                        <p className="pb-muted" style={{ margin: "4px 0 0" }}>
                          {a.approved} of {a.questions} answers approved
                          {a.dueOn && ` · due ${formatDay(a.dueOn)}`}
                          {a.overdue && (
                            <span className="pb-badge pb-badge--warn" style={{ marginLeft: 6 }}>
                              Past due
                            </span>
                          )}
                        </p>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <EmptyState title="No open applications">
                    {data.canEdit
                      ? "Paste a funder's checklist and questions, and we'll show what's ready and help you answer from your vault."
                      : "When an owner or manager starts one, it shows here."}
                  </EmptyState>
                )}
                {data.canEdit && (
                  <p>
                    <Link className="pb-button pb-button--accent" href={`${base}/applications#new`}>
                      Start an application
                    </Link>
                  </p>
                )}
                {data.applications.some((a) => a.status !== "open") && (
                  <p className="pb-muted">
                    {data.applications.filter((a) => a.status !== "open").length} more (
                    {[
                      ...new Set(
                        data.applications
                          .filter((a) => a.status !== "open")
                          .map((a) => APPLICATION_STATUS[a.status]),
                      ),
                    ]
                      .join(", ")
                      .toLowerCase()}
                    ) on the applications page.
                  </p>
                )}
              </section>
            )}
          </div>
          <aside className="pb-stack">
            {data.modules.vault && (
              <section className="pb-card" aria-labelledby="h-vault">
                <h2 id="h-vault">Your vault</h2>
                <p style={{ margin: "0 0 4px" }}>
                  <strong>{data.counts.evidence}</strong> pieces of evidence
                </p>
                <p className="pb-muted" style={{ margin: "0 0 12px" }}>
                  {data.counts.verified} checked against records · {data.counts.counted} counted
                  from your workspace
                </p>
                <Link className="pb-button pb-button--quiet" href={`${base}/vault`}>
                  Open the vault
                </Link>
              </section>
            )}
            {data.expiring.length > 0 && (
              <section className="pb-card pb-card--cream" aria-labelledby="h-exp">
                <h2 id="h-exp">Renew soon</h2>
                <ul className="pb-list">
                  {data.expiring.map((e) => (
                    <li key={e.id}>
                      <strong>{e.title}</strong>
                      <br />
                      <span
                        className={
                          e.expiry === "expired"
                            ? "pb-badge pb-badge--sensitive"
                            : "pb-badge pb-badge--warn"
                        }
                      >
                        {e.expiry === "expired" ? "Expired" : "Expires"} {formatDay(e.expiresOn)}
                      </span>
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {data.modules.credit && (
              <section className="pb-card" aria-labelledby="h-credit">
                <h2 id="h-credit">Business credit</h2>
                <p className="pb-muted">
                  Track your D-U-N-S number, bureau files and the supplier accounts that build your
                  business credit.
                </p>
                <Link className="pb-button pb-button--quiet" href={`${base}/credit`}>
                  Open the credit tracker
                </Link>
              </section>
            )}
            {data.modules.portfolios && (
              <section className="pb-card" aria-labelledby="h-port">
                <h2 id="h-port">Portfolios</h2>
                <p className="pb-muted">
                  Pick evidence for a funder or buyer and download a branded PDF.
                </p>
                <Link className="pb-button pb-button--quiet" href={`${base}/portfolios`}>
                  Open portfolios
                </Link>
              </section>
            )}
          </aside>
        </div>
      )}
    </ProofFrame>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Overview />
    </WorkspacePage>
  );
}
