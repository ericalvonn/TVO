"use client";

import Link from "next/link";
import { use, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { CalendarLine } from "@/components/Calendar";
import { MoneyReceived } from "@/components/MoneyReceived";
import {
  Messages,
  PageHead,
  Stat,
  formatDay,
  formatMinutes,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { Icon } from "@/components/Icon";
import { api } from "@/lib/api";
import { addDays, type CalendarFeed } from "@/lib/calendar";
import type { InvoiceList } from "@/lib/money";
import { isoDay } from "@/lib/scheduling";
import type { StudioSummary } from "@/components/Studio";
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
      <li>
        <TaskCard
          slug={ws.slug}
          task={{ ...step.task, title: step.title, status: "open" }}
          why={step.why}
          onChanged={onChanged}
        />
      </li>
    );
  return (
    <li>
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

interface Counts {
  openItems: number;
  dueItems: number;
}

const DECIDE: Record<string, string> = {
  approve_studio_work: "Review and decide",
  approve_product: "Review and decide",
  approve_order: "See the price",
  approve_campaign: "Read it and decide",
  duplicates: "Review possible duplicates",
  assign: "Choose who handles it",
  evidence_expiring: "Add the new one",
  approve_answers: "Read them and decide",
  invoices_overdue: "See who owes you",
  pay_billing: "See the invoice",
  task: "Open your roadmap",
};

function Briefing() {
  const ws = useWs();
  const tz = ws.info.org.timezone;
  const has = (m: string) => ws.info.entitlements.modules.includes(m);
  const staff = ws.manage || ws.role === "staff";
  const { data: b, error, reload } = useApi<Briefing>(`/api/orgs/${ws.slug}/briefing`);
  const counts = useApi<Counts>(`/api/orgs/${ws.slug}/counts`);
  const invoices = useApi<InvoiceList>(
    ws.manage && has("invoices") ? `/api/ws/${ws.slug}/invoices` : null,
  );
  const today = isoDay(tz);
  const week = useApi<CalendarFeed>(
    staff ? `/api/orgs/${ws.slug}/calendar?from=${today}&to=${addDays(today, 6)}` : null,
  );
  const firstName = ws.me.user.name.split(" ")[0];
  const link = (href: string) => `${ws.base}/${href}`;
  const money = ws.manage && (has("invoices") || has("donations"));
  const whole = (c: number) => formatMoney(c).replace(/\.00$/, "");
  const n = b?.decisions.length ?? 0;
  return (
    <>
      <PageHead title={firstName ? `Good to see you, ${firstName}.` : "Good to see you."}>
        {!b
          ? "Getting your day ready…"
          : n
            ? `${n === 1 ? "One thing needs" : `${n} things need`} your decision.`
            : "Nothing needs your decision right now."}
      </PageHead>
      {error && <Messages error={error.message} done={null} />}
      {b && (
        <div className="pb-stack">
          {!b.profileComplete && ws.manage && (
            <section className="pb-card d-teal" aria-labelledby="profile-h">
              <h2 id="profile-h">Tell us how you work</h2>
              <p>
                Ten short questions set up your workspace in your own words. You can stop and come
                back any time.
              </p>
              <Link className="pb-button" href={link("onboarding")}>
                Start my Operating Profile
              </Link>
            </section>
          )}
          <div className="d-cols">
            <section className="pb-card d-wide d-orange" aria-labelledby="h-decisions">
              <h2 id="h-decisions">Needs your decision</h2>
              {b.decisions.length ? (
                <ul className="pb-list">
                  {b.decisions.map((x) => (
                    <li
                      key={x.title}
                      className="pb-row"
                      style={{ justifyContent: "space-between", gap: "10px 16px" }}
                    >
                      <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                        <strong>{x.title}</strong>
                        {x.detail && (
                          <p className="pb-muted" style={{ margin: 0 }}>
                            {x.detail}
                          </p>
                        )}
                      </div>
                      <Link className="pb-button pb-button--quiet" href={link(x.href)}>
                        {DECIDE[x.kind ?? ""] ?? "Take a look"}
                      </Link>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pb-muted" style={{ margin: 0 }}>
                  You&apos;re all caught up. Anything that needs your approval will wait here.
                </p>
              )}
            </section>
            <section className="pb-card d-narrow d-teal d-plain d-assist" aria-labelledby="h-next">
              <h2 id="h-next">
                <span className="d-tile">
                  <Icon name="spark" />
                </span>
                Your next best step
              </h2>
              {b.nextSteps.length ? (
                <ul className="pb-list">
                  {b.nextSteps.map((x) => (
                    <NextStep
                      key={x.task?.id ?? x.title}
                      step={x}
                      onChanged={() => void reload()}
                    />
                  ))}
                </ul>
              ) : (
                <>
                  <h3>Nothing pressing</h3>
                  <p style={{ margin: 0 }}>
                    We&apos;ll suggest one clear next step at a time as your workspace grows.
                  </p>
                </>
              )}
            </section>
          </div>
          <div className="d-stats">
            {invoices.data && (
              <>
                <Stat
                  icon="bill"
                  label="Waiting to be paid"
                  value={whole(invoices.data.totals.openCents)}
                  note={
                    invoices.data.totals.overdue
                      ? `${invoices.data.totals.overdue} past due`
                      : "None past due"
                  }
                  href={link("invoices")}
                />
                <Stat
                  icon="chart"
                  label="Paid this month"
                  value={whole(invoices.data.totals.paidThisMonthCents)}
                  note="From invoices"
                  href={link("money")}
                />
              </>
            )}
            {counts.data && (
              <Stat
                icon="box"
                label={`Open ${ws.labels.items.toLowerCase()}`}
                value={counts.data.openItems}
                note={
                  counts.data.dueItems
                    ? `${counts.data.dueItems} due this week`
                    : "None due this week"
                }
                href={link("items")}
              />
            )}
            {b.studio?.launched && (
              <Stat
                icon="clock"
                label="Studio time left"
                value={formatMinutes(b.studio.remainingMinutes)}
                note={`of ${formatMinutes(b.studio.allowanceMinutes)} this month`}
                href={link("studio-work")}
              />
            )}
          </div>
          <div className="d-cols">
            {money && <MoneyReceived />}
            <section className="pb-card d-narrow" aria-labelledby="h-week">
              <h2 id="h-week">This week</h2>
              {staff ? (
                week.data && week.data.items.length ? (
                  <>
                    <ul className="pb-list">
                      {week.data.items.slice(0, 5).map((i) => (
                        <li key={i.kind + i.id}>
                          <CalendarLine i={i} />
                        </li>
                      ))}
                    </ul>
                    <p style={{ margin: "12px 0 0" }}>
                      <Link href={link("calendar")}>
                        {week.data.items.length > 5
                          ? `See all ${week.data.items.length} on your calendar`
                          : "Open your calendar"}
                      </Link>
                    </p>
                  </>
                ) : (
                  <p className="pb-muted" style={{ margin: 0 }}>
                    {week.data ? "Nothing on your calendar this week." : "Loading…"}
                  </p>
                )
              ) : b.thisWeek.openItems.length ? (
                <ul className="pb-list">
                  {b.thisWeek.openItems.map((i) => (
                    <li key={i.ref}>
                      <Link href={link(`items/${i.ref}`)}>{i.title}</Link>
                      <p className="pb-muted" style={{ margin: 0 }}>
                        {i.stage}
                        {i.dueOn ? `, due ${formatDay(i.dueOn)}` : ""}
                      </p>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="pb-muted" style={{ margin: 0 }}>
                  Nothing due this week.
                </p>
              )}
            </section>
          </div>
          <section className="pb-card" aria-labelledby="h-handled">
            <h2 id="h-handled">Handled for you</h2>
            {b.handled.length ? (
              <ul className="pb-list">
                {b.handled.map((x) => (
                  <li key={x.title}>
                    <strong>
                      <Link href={link(x.href)}>{x.title}</Link>
                    </strong>
                    {x.detail && (
                      <p className="pb-muted" style={{ margin: 0 }}>
                        {x.detail}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            ) : (
              <p className="pb-muted" style={{ margin: 0 }}>
                Work done for you, like confirmations and status updates, will show here.
              </p>
            )}
          </section>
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
