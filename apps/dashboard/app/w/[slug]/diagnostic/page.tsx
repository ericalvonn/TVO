"use client";

import Link from "next/link";
import { use, useRef, useState } from "react";
import { DiagnosticForm, ResultsView } from "@/components/Roadmap";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, Messages, formatDay, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import type { Diagnostic, Question, Results } from "@/lib/roadmap";

interface Data {
  questions: Question[];
  latest: Diagnostic | null;
  history: { id: string; takenAt: string; overall: number }[];
}

function DiagnosticPage() {
  const ws = useWs();
  const { data, error, reload } = useApi<Data>(ws.manage ? `/api/ws/${ws.slug}/diagnostic` : null);
  const [taking, setTaking] = useState(false);
  const [fresh, setFresh] = useState<Results | null>(null);
  const act = useAction();
  const resultsRef = useRef<HTMLHeadingElement>(null);
  if (!ws.manage) return <Alert kind="info">The diagnostic is for owners and managers.</Alert>;
  const showForm = data && (taking || !data.latest) && !fresh;

  return (
    <>
      <h1>Diagnostic</h1>
      <p className="pb-muted">
        Twelve questions across strategy, brand and website, systems, marketing and proof. Your
        answers go to the studio to shape your roadmap; nobody else sees them.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      {fresh && (
        <section aria-labelledby="h-fresh" className="pb-card" style={{ marginTop: 24 }}>
          <h2 id="h-fresh" ref={resultsRef} tabIndex={-1}>
            Your results
          </h2>
          <ResultsView r={fresh} heading="h3" />
          <p style={{ marginTop: 16 }}>
            The studio will review your answers and add the next steps to your{" "}
            <Link href={`${ws.base}/roadmap`}>roadmap</Link>.
          </p>
        </section>
      )}
      {showForm && (
        <section aria-labelledby="h-take" style={{ marginTop: 24 }}>
          <h2 id="h-take">{data.latest ? "Take it again" : "Take the diagnostic"}</h2>
          <DiagnosticForm
            questions={data.questions}
            busy={act.busy}
            onSubmit={(answers) =>
              void act
                .run(async () => {
                  const r = await api<{ results: Results }>(`/api/ws/${ws.slug}/diagnostic`, {
                    body: { answers },
                  });
                  setFresh(r.results);
                  setTaking(false);
                  void reload();
                })
                .then((ok) => ok && setTimeout(() => resultsRef.current?.focus(), 0))
            }
          />
          <Messages error={act.error} done={null} />
          {data.latest && (
            <button type="button" className="pb-link-button" onClick={() => setTaking(false)}>
              Keep my last results
            </button>
          )}
        </section>
      )}
      {data?.latest && !showForm && !fresh && (
        <section aria-labelledby="h-latest" className="pb-card" style={{ marginTop: 24 }}>
          <h2 id="h-latest">Your results from {formatDay(data.latest.takenAt)}</h2>
          <ResultsView r={data.latest.results} heading="h3" />
          <details style={{ marginTop: 16 }}>
            <summary
              className="pb-link-button"
              style={{ display: "inline-flex", alignItems: "center" }}
            >
              Your answers
            </summary>
            <ol className="pb-list">
              {data.latest.answers.map((a, i) => (
                <li key={i}>
                  <p style={{ margin: 0 }}>{a.prompt}</p>
                  <p className="pb-muted" style={{ margin: 0 }}>
                    {a.answer}
                  </p>
                </li>
              ))}
            </ol>
          </details>
          <button
            type="button"
            className="pb-button"
            style={{ marginTop: 16 }}
            onClick={() => setTaking(true)}
          >
            Take it again
          </button>
        </section>
      )}
      {data && data.history.length > 1 && (
        <section aria-labelledby="h-history" style={{ marginTop: 32 }}>
          <h2 id="h-history">Past results</h2>
          <ul className="pb-list">
            {data.history.map((h) => (
              <li key={h.id}>
                {formatDay(h.takenAt)}: <strong>{h.overall}%</strong>
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <DiagnosticPage />
    </WorkspacePage>
  );
}
