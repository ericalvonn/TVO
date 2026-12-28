"use client";

import Link from "next/link";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { EmptyState, Messages, formatDay, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import { StudioMeter, type StudioSummary } from "@/components/Studio";
import { TaskCard } from "@/components/Roadmap";

interface Entry {
  kind?: string;
  title: string;
  detail?: string;
  why?: string;
  href: string;
  task?: {
    id: string;
    suggestedMode: string;
    mode: string | null;
    knowledgeSlug: string | null;
    assistHref: string | null;
    serviceRequestStatus: string | null;
  };
}
interface Briefing {
  handled: Entry[];
  decisions: Entry[];
  nextSteps: Entry[];
  thisWeek: {
    appointments: unknown[];
    events: unknown[];
    openItems: {
      ref: string;
      title: string;
      dueOn: string | null;
      stage: string;
      mine: boolean;
    }[];
    campaignsAwaitingApproval: unknown[];
  };
  studio: StudioSummary | null;
  profileComplete: boolean;
}

function NextStep({ step, onChanged }: { step: Entry; onChanged: () => void }) {
  const ws = useWs();
  const [guide, setGuide] = useState(false);
  const act = useAction();
  if (step.task)
    return (
      <li className="pb-card">
        <p className="pb-eyebrow" style={{ margin: "0 0 4px" }}>
          From your roadmap
        </p>
        <TaskCard
          slug={ws.slug}
          task={{ ...step.task, title: step.title, status: "open" }}
          why={step.why}
          onChanged={onChanged}
        />
      </li>
    );
  return (
    <li className="pb-card">
      <h3>{step.title}</h3>
      {step.why && <p className="pb-muted">{step.why}</p>}
      {guide && (
        <div className="pb-card pb-card--cream" style={{ marginBottom: 12 }}>
          <p style={{ margin: 0 }}>
            Open the page below and follow the prompts there. Every change you make can be undone,
            and nothing is sent to anyone without your say-so.
          </p>
        </div>
      )}
      <div className="pb-row">
        <button
          type="button"
          className="pb-button pb-button--quiet"
          aria-expanded={guide}
          onClick={() => setGuide((g) => !g)}
        >
          Guide me
        </button>
        <Link className="pb-button pb-button--quiet" href={`${ws.base}/${step.href}`}>
          Assist me
        </Link>
        {ws.manage && (
          <button
            type="button"
            className="pb-button"
            disabled={act.busy || act.done !== null}
            onClick={() =>
              void act.run(
                () =>
                  api(`/api/orgs/${ws.slug}/studio-work`, {
                    body: { title: step.title, details: step.why ?? "" },
                  }),
                "Sent to your studio. They'll scope it and tell you before any extra time is used.",
              )
            }
          >
            Handle it for me
          </button>
        )}
      </div>
      <Messages error={act.error} done={act.done} />
    </li>
  );
}

function Briefing() {
  const ws = useWs();
  const { data: b, error, reload } = useApi<Briefing>(`/api/orgs/${ws.slug}/briefing`);
  const firstName = ws.me.user.name.split(" ")[0];
  const link = (href: string) => `${ws.base}/${href}`;
  return (
    <>
      <h1>{firstName ? `Good to see you, ${firstName}.` : "Your briefing"}</h1>
      <p className="pb-muted">
        Here&apos;s what was handled for you, what needs your decision, and your next best step.
      </p>
      {error && <Messages error={error.message} done={null} />}
      {b && !b.profileComplete && ws.manage && (
        <div className="pb-card pb-card--cream" style={{ marginBottom: 24 }}>
          <h2>Tell us how you work</h2>
          <p>
            Ten short questions set up your workspace in your own words. You can stop and come back
            any time.
          </p>
          <Link className="pb-button pb-button--accent" href={link("onboarding")}>
            Start my Operating Profile
          </Link>
        </div>
      )}
      {b && (
        <div className="pb-grid" style={{ marginTop: 24 }}>
          <section aria-labelledby="h-handled">
            <h2 id="h-handled">Handled for you</h2>
            {b.handled.length ? (
              <ul className="pb-list">
                {b.handled.map((x) => (
                  <li key={x.title}>
                    <Link href={link(x.href)}>
                      <strong>{x.title}</strong>
                    </Link>
                    {x.detail && (
                      <p className="pb-muted" style={{ margin: 0 }}>
                        {x.detail}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="Nothing yet">
                Work done for you, like confirmations and status updates, will show here.
              </EmptyState>
            )}
          </section>
          <section aria-labelledby="h-decisions">
            <h2 id="h-decisions">Decisions needed</h2>
            {b.decisions.length ? (
              <ul className="pb-list">
                {b.decisions.map((x) => (
                  <li key={x.title}>
                    <p style={{ margin: 0 }}>
                      <strong>{x.title}</strong>
                    </p>
                    {x.detail && (
                      <p className="pb-muted" style={{ margin: "4px 0 8px" }}>
                        {x.detail}
                      </p>
                    )}
                    <Link className="pb-button pb-button--quiet" href={link(x.href)}>
                      {x.kind === "approve_studio_work" || x.kind === "approve_product"
                        ? "Review and decide"
                        : x.kind === "approve_campaign"
                          ? "Read it and decide"
                          : x.kind === "duplicates"
                            ? "Review possible duplicates"
                            : "Choose who handles it"}
                    </Link>
                  </li>
                ))}
              </ul>
            ) : (
              <EmptyState title="You're all caught up">
                Anything that needs your approval will wait here for you.
              </EmptyState>
            )}
          </section>
          <section aria-labelledby="h-next">
            <h2 id="h-next">Your next best step</h2>
            {b.nextSteps.length ? (
              <ul className="pb-list pb-stack">
                {b.nextSteps.map((x) => (
                  <NextStep key={x.task?.id ?? x.title} step={x} onChanged={() => void reload()} />
                ))}
              </ul>
            ) : (
              <EmptyState title="Nothing pressing">
                We&apos;ll suggest one clear next step at a time as your workspace grows.
              </EmptyState>
            )}
          </section>
        </div>
      )}
      {b && (
        <div className="pb-grid" style={{ marginTop: 32 }}>
          <section aria-labelledby="h-week" className="pb-card">
            <h2 id="h-week">This week</h2>
            {b.thisWeek.openItems.length ? (
              <ul className="pb-list">
                {b.thisWeek.openItems.map((i) => (
                  <li key={i.ref}>
                    <Link href={link(`items/${i.ref}`)}>
                      {i.ref} · {i.title}
                    </Link>
                    <p className="pb-muted" style={{ margin: 0 }}>
                      {i.stage}
                      {i.dueOn ? ` · due ${formatDay(i.dueOn)}` : ""}
                      {i.mine ? " · yours" : ""}
                    </p>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="pb-muted" style={{ margin: 0 }}>
                Nothing due this week.
              </p>
            )}
            <p className="pb-muted" style={{ margin: "12px 0 0", fontSize: "0.875rem" }}>
              Appointments, events and campaigns join this list in later phases.
            </p>
          </section>
          {b.studio && (
            <section aria-labelledby="h-studio" className="pb-card">
              <h2 id="h-studio">Studio time</h2>
              <StudioMeter s={b.studio} />
              <p style={{ margin: "12px 0 0" }}>
                <Link href={link("studio-work")}>Ask the studio for something</Link>
              </p>
            </section>
          )}
        </div>
      )}
    </>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <Briefing />
    </WorkspacePage>
  );
}
