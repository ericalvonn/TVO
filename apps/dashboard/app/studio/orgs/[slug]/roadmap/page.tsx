"use client";

import Link from "next/link";
import { use } from "react";
import { DiagnosticAnswers, RoadmapReview } from "@/components/RoadmapReview";
import { Shell } from "@/components/Shell";
import { Alert, useApi } from "@/components/ui";
import type { Diagnostic, DraftState, RoadmapItem } from "@/lib/roadmap";
import { SessionGate } from "@/lib/session";

interface Data {
  org: { slug: string; name: string; type: string };
  diagnostic: Diagnostic | null;
  items: RoadmapItem[];
  drafting: DraftState;
}

function OrgRoadmap({ slug }: { slug: string }) {
  const { data, error, reload } = useApi<Data>(`/api/studio/orgs/${slug}/roadmap`);
  return (
    <Shell>
      <p>
        <Link href={`/studio/orgs/${slug}`}>← {data?.org.name ?? "Organization"}</Link>
      </p>
      <p className="pb-eyebrow">Studio</p>
      <h1>Roadmap review{data ? `: ${data.org.name}` : ""}</h1>
      <p className="pb-muted">
        Drafts use the latest diagnostic, the Operating Profile and activity counts. Approve a step
        to put it on their home page with Guide me, Assist me and Handle it for me.
      </p>
      {error && <Alert kind="error">{error.message}</Alert>}
      {data && (
        <div className="pb-split" style={{ marginTop: 24 }}>
          <section aria-labelledby="h-road">
            <h2 id="h-road">Steps</h2>
            <RoadmapReview
              items={data.items}
              drafting={data.drafting}
              target={{ orgSlug: slug }}
              onChanged={() => void reload()}
            />
          </section>
          <section aria-labelledby="h-diag">
            <h2 id="h-diag">Latest diagnostic</h2>
            {data.diagnostic ? (
              <DiagnosticAnswers d={data.diagnostic} />
            ) : (
              <p className="pb-muted">
                They haven&apos;t taken it yet. Drafts can still use their profile and activity.
              </p>
            )}
          </section>
        </div>
      )}
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <SessionGate>
      <OrgRoadmap slug={slug} />
    </SessionGate>
  );
}
