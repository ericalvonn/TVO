"use client";

import { use, useEffect, useState } from "react";
import { Shell } from "@/components/Shell";
import { Alert, EmptyState } from "@/components/ui";
import { WorkspaceHeader } from "@/components/WorkspaceNav";
import { api } from "@/lib/api";
import { SessionGate, useSession } from "@/lib/session";
import { useOrg } from "@/lib/useOrg";

interface Briefing {
  handled: unknown[];
  decisions: unknown[];
  nextSteps: unknown[];
}

function BriefingPage({ slug }: { slug: string }) {
  const { me } = useSession();
  const { info, error } = useOrg(slug);
  const [briefing, setBriefing] = useState<Briefing | null>(null);
  useEffect(() => {
    api<Briefing>(`/api/orgs/${slug}/briefing`).then(setBriefing, () => {});
  }, [slug]);

  const firstName = me.user.name.split(" ")[0];
  return (
    <Shell current={slug}>
      {error && <Alert kind="error">{error}</Alert>}
      {info && (
        <>
          <WorkspaceHeader info={info} isStudioAdmin={me.user.isStudioAdmin} />
          <h1>{firstName ? `Good to see you, ${firstName}.` : "Your briefing"}</h1>
          <p className="pb-muted">
            Here&apos;s what was handled for you, what needs your decision, and your next best step.
          </p>
          <div
            style={{
              display: "grid",
              gap: 16,
              gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))",
              marginTop: 24,
            }}
          >
            <section aria-labelledby="h-handled">
              <h2 id="h-handled">Handled for you</h2>
              {briefing?.handled.length ? null : (
                <EmptyState title="Nothing yet">
                  Your studio is setting things up. Work done for you will show here.
                </EmptyState>
              )}
            </section>
            <section aria-labelledby="h-decisions">
              <h2 id="h-decisions">Decisions needed</h2>
              {briefing?.decisions.length ? null : (
                <EmptyState title="You're all caught up">
                  Anything that needs your approval will wait here for you.
                </EmptyState>
              )}
            </section>
            <section aria-labelledby="h-next">
              <h2 id="h-next">Your next best step</h2>
              {briefing?.nextSteps.length ? null : (
                <EmptyState title="Coming soon">
                  Once your Operating Profile is filled in, we&apos;ll suggest one clear next step
                  at a time.
                </EmptyState>
              )}
            </section>
          </div>
        </>
      )}
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <SessionGate>
      <BriefingPage slug={slug} />
    </SessionGate>
  );
}
