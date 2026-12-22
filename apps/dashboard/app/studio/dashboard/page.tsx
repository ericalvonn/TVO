"use client";

import Link from "next/link";
import { Shell } from "@/components/Shell";
import { Alert, EmptyState, formatDay, formatMinutes, formatMoney, useApi } from "@/components/ui";
import { SessionGate } from "@/lib/session";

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
  return (
    <Shell>
      <p className="pb-eyebrow">
        <Link href="/studio">Studio</Link>
      </p>
      <h1>Studio dashboard</h1>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {d && (
        <div className="pb-stack">
          <section aria-label="Totals" className="pb-grid">
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Monthly recurring revenue
              </p>
              <p className="pb-stat">{formatMoney(d.mrrCents)}</p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {d.paying} paying of {d.clients} clients
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Studio hours this month
              </p>
              <p className="pb-stat">
                {formatMinutes(d.hours.usedMinutes)} of {formatMinutes(d.hours.allowanceMinutes)}
              </p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {d.hours.overageMinutes
                  ? `${formatMinutes(d.hours.overageMinutes)} over plans`
                  : "None over plans"}
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Clients who may leave
              </p>
              <p className="pb-stat">{d.atRisk}</p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {d.churned90Days} left in the last 90 days
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Plans
              </p>
              <ul className="pb-list" style={{ margin: 0 }}>
                {d.plans.map((p) => (
                  <li key={p.code}>
                    {p.name}: {p.count}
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
