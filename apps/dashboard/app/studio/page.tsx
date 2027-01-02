"use client";

import Link from "next/link";
import { Shell } from "@/components/Shell";
import type { WorkRequest } from "@/components/Studio";
import {
  Alert,
  EmptyState,
  PageHead,
  Stat,
  formatDay,
  formatMinutes,
  formatMoney,
  useApi,
} from "@/components/ui";
import type { Order } from "@/lib/orders";
import { SessionGate, useSession } from "@/lib/session";

interface OrgRow {
  slug: string;
  name: string;
  type: string;
  status: string;
  plan: string | null;
  monthlyCents: number;
  billing: string | null;
  termEndsOn: string | null;
  cancelOn: string | null;
  hours: {
    launched: boolean;
    allowanceMinutes: number;
    usedMinutes: number;
    overageMinutes: number;
  };
  pastDue: number;
  lastActivity: string | null;
  texting: "ready" | "not_started" | "in_progress";
  signals: string[];
  risk: number;
}
interface Dashboard {
  mrrCents: number;
  clients: number;
  paying: number;
  atRisk: number;
  plans: { code: string; name: string; count: number }[];
  hours: { allowanceMinutes: number; usedMinutes: number; overageMinutes: number };
  churned90Days: number;
  orgs: OrgRow[];
}

const SIGNAL: Record<string, string> = {
  past_due: "Invoice past due",
  cancelling: "Cancelling",
  quiet: "No activity in 30 days",
  term_ending: "Term ends within 60 days",
  over_hours: "Over studio hours",
};
const TEXTING: Record<OrgRow["texting"], string> = {
  ready: "On",
  in_progress: "Registering",
  not_started: "Not started",
};
const RISK = ["Fine", "Watch", "At risk"];

function StudioDashboard() {
  const r = useApi<Dashboard>("/api/studio/dashboard");
  const d = r.data;
  const { me } = useSession();
  const name = me.user.name.split(" ")[0];
  const orders = useApi<Order[]>("/api/studio/orders");
  const work = useApi<WorkRequest[]>("/api/studio/work");
  const leads = useApi<{ leads: { overdue: boolean }[] }>("/api/studio/leads?status=open");
  const news = useApi<{
    newsletters: {
      org: { name: string };
      campaignStatus: string | null;
      uploadedAt: string | null;
    }[];
  }>("/api/studio/newsletters");
  const ready = Boolean(news.data && orders.data && work.data && leads.data);
  const many = (n: number, one: string, more: string) => (n === 1 ? `1 ${one}` : `${n} ${more}`);
  const price = orders.data?.filter((o) => o.status === "requested") ?? [];
  const start = orders.data?.filter((o) => o.status === "approved" && o.paid) ?? [];
  const design =
    news.data?.newsletters.filter(
      (n) => n.campaignStatus === "draft" || (!n.campaignStatus && !n.uploadedAt),
    ) ?? [];
  const scope = work.data?.filter((w) => w.status === "requested") ?? [];
  const waiting = leads.data?.leads ?? [];
  const late = waiting.filter((l) => l.overdue).length;
  const from = (names: string[]) => `From ${[...new Set(names)].slice(0, 3).join(", ")}`;
  const todo = [
    price.length + start.length > 0 && {
      title: [
        price.length && many(price.length, "order needs a price", "orders need a price"),
        start.length && many(start.length, "paid order to start", "paid orders to start"),
      ]
        .filter(Boolean)
        .join(", "),
      detail: from([...price, ...start].map((o) => o.org.name)),
      href: "/studio/orders",
      action: "Open orders",
    },
    design.length > 0 && {
      title: many(
        design.length,
        "newsletter to design or change",
        "newsletters to design or change",
      ),
      detail: from(design.map((n) => n.org.name)),
      href: "/studio/newsletters",
      action: "Open newsletters",
    },
    scope.length > 0 && {
      title: many(scope.length, "work request to scope", "work requests to scope"),
      detail: from(scope.map((w) => w.org.name)),
      href: "/studio/work",
      action: "Open requests",
    },
    waiting.length > 0 && {
      title: many(waiting.length, "lead waiting for a roadmap", "leads waiting for a roadmap"),
      detail: late
        ? `${late} past the 7 business days we promised`
        : "All within the 7 days we promised",
      href: "/studio/leads",
      action: "Open leads",
    },
  ].filter((t) => t !== false);
  return (
    <Shell>
      <PageHead
        title={name ? `Good to see you, ${name}.` : "Good to see you."}
        actions={
          <Link className="pb-button" href="/studio/orgs/new">
            Add an organization
          </Link>
        }
      >
        {!ready
          ? "Getting your day ready…"
          : todo.length
            ? "Here's what's waiting on you, and how your clients are doing."
            : "Nothing is waiting on you. Here's how your clients are doing."}
      </PageHead>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {ready && (
        <section className="pb-card d-orange" aria-labelledby="todo-h" style={{ marginBottom: 20 }}>
          <h2 id="todo-h">{todo.length ? "Waiting on you" : "You're all caught up"}</h2>
          {todo.length ? (
            <ul className="pb-list">
              {todo.map((t) => (
                <li
                  key={t.href}
                  className="pb-row"
                  style={{ justifyContent: "space-between", gap: "10px 16px" }}
                >
                  <div style={{ flex: "1 1 240px", minWidth: 0 }}>
                    <strong>{t.title}</strong>
                    <p style={{ margin: 0 }}>{t.detail}</p>
                  </div>
                  <Link className="pb-button pb-button--quiet" href={t.href}>
                    {t.action}
                  </Link>
                </li>
              ))}
            </ul>
          ) : (
            <p style={{ margin: 0 }}>New orders, requests and leads will show here.</p>
          )}
        </section>
      )}
      {d && (
        <div className="pb-stack">
          <section aria-label="Totals" className="d-stats">
            <Stat
              icon="chart"
              label="Monthly revenue"
              value={formatMoney(d.mrrCents).replace(/\.00$/, "")}
              note={`${d.paying} paying of ${d.clients} clients`}
            />
            <Stat
              icon="clock"
              label="Studio hours this month"
              value={formatMinutes(d.hours.usedMinutes)}
              note={`of ${formatMinutes(d.hours.allowanceMinutes)}${
                d.hours.overageMinutes
                  ? `, ${formatMinutes(d.hours.overageMinutes)} over plans`
                  : ""
              }`}
            />
            <Stat
              icon="people"
              label="Clients who may leave"
              value={d.atRisk}
              note={`${d.churned90Days} left in the last 90 days`}
            />
            <div className="d-stat">
              <span>Plans</span>
              <ul style={{ listStyle: "none", margin: 0, padding: 0 }}>
                {d.plans.map((p) => (
                  <li key={p.code}>
                    {p.name}: <strong>{p.count}</strong>
                  </li>
                ))}
              </ul>
            </div>
          </section>

          <h2>Clients</h2>
          {!d.orgs.length && <EmptyState title="No clients yet" />}
          {d.orgs.length > 0 && (
            <table className="pb-table pb-table--stack">
              <thead>
                <tr>
                  <th scope="col">Client</th>
                  <th scope="col">Plan</th>
                  <th scope="col" className="pb-num">
                    Monthly
                  </th>
                  <th scope="col">Studio hours</th>
                  <th scope="col">Texting</th>
                  <th scope="col">Signals</th>
                </tr>
              </thead>
              <tbody>
                {d.orgs.map((o) => (
                  <tr key={o.slug}>
                    <td data-label="Client">
                      <Link href={`/studio/orgs/${o.slug}`}>
                        <strong>{o.name}</strong>
                      </Link>
                      <br />
                      <span className="pb-muted">
                        {o.lastActivity
                          ? `Last active ${formatDay(o.lastActivity)}`
                          : "No activity yet"}
                      </span>
                    </td>
                    <td data-label="Plan">{o.plan ?? "—"}</td>
                    <td data-label="Monthly" className="pb-num">
                      {formatMoney(o.monthlyCents)}
                    </td>
                    <td data-label="Studio hours">
                      {o.hours.launched
                        ? `${formatMinutes(o.hours.usedMinutes)} of ${formatMinutes(o.hours.allowanceMinutes)}`
                        : "Not launched"}
                    </td>
                    <td data-label="Texting">{TEXTING[o.texting]}</td>
                    <td data-label="Signals">
                      <span className={`pb-badge${o.risk ? " pb-badge--warn" : ""}`}>
                        {RISK[o.risk] ?? "Watch"}
                      </span>
                      {o.signals.length > 0 && (
                        <ul className="pb-list" style={{ margin: "4px 0 0" }}>
                          {o.signals.map((s) => (
                            <li key={s}>{SIGNAL[s] ?? s}</li>
                          ))}
                        </ul>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <StudioDashboard />
    </SessionGate>
  );
}
