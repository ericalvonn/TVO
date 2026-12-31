"use client";

import Link from "next/link";
import { Shell } from "@/components/Shell";
import { Alert, formatDate, useApi } from "@/components/ui";
import { SessionGate } from "@/lib/session";

interface System {
  checkedAt: string;
  lastBeatAt: string | null;
  workers: { name: string; beatAt: string; detail: { jobs?: number; ms?: number } }[];
  jobs: {
    waiting: number;
    overdue: number;
    failedLastDay: number;
    retrying: number;
    recentFailures: {
      id: number;
      kind: string;
      attempts: number;
      error: string | null;
      failedAt: string;
    }[];
  };
  webhooks: Record<string, number>;
  serverErrorsLastHour: number;
  serverErrors: { route: string; at: string }[];
  alerts: { key: string; at: string; detail: { title?: string } }[];
  lastRestoreTest: { at: string; detail: { tables?: number; rows?: number; ok?: boolean } } | null;
  lastBackup?: {
    at: string;
    detail: { dumpBytes?: number; filesTotal?: number; filesCopied?: number };
  } | null;
  lastBackupFailure?: { at: string; detail: { error?: string } } | null;
  problems: { key: string; title: string; detail: string }[];
  providers: Record<string, string>;
  legal: { privacyUrl: string | null; termsUrl: string | null };
  alertTo: string[];
}

const PROVIDER: Record<string, string> = {
  email: "Email",
  sms: "Texting",
  payments: "Payments",
  storage: "File storage",
};

function SystemHealth() {
  const r = useApi<System>("/api/studio/system");
  const d = r.data;
  return (
    <Shell>
      <p className="pb-eyebrow">
        <Link href="/studio">Studio</Link>
      </p>
      <h1>System health</h1>
      <p className="pb-muted">
        Alerts go by email to {d ? d.alertTo.join(", ") || "nobody yet" : "studio admins"}, at most
        once an hour for each problem.
      </p>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {d && (
        <div className="pb-stack">
          {d.problems.length ? (
            <section aria-labelledby="problems-h" className="pb-card pb-stack" role="alert">
              <h2 id="problems-h">Needs attention</h2>
              <ul className="pb-list" style={{ margin: 0 }}>
                {d.problems.map((p) => (
                  <li key={p.key}>
                    <strong>{p.title}.</strong> {p.detail}
                  </li>
                ))}
              </ul>
            </section>
          ) : (
            <Alert kind="success">Everything is working. Checked {formatDate(d.checkedAt)}.</Alert>
          )}

          <section aria-label="Totals" className="pb-grid">
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Background worker
              </p>
              <p className="pb-stat">{d.lastBeatAt ? formatDate(d.lastBeatAt) : "Never"}</p>
              <p className="pb-muted" style={{ margin: 0 }}>
                last checked in{d.workers.length > 1 ? ` · ${d.workers.length} workers today` : ""}
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Jobs waiting
              </p>
              <p className="pb-stat">{d.jobs.waiting}</p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {d.jobs.overdue} overdue · {d.jobs.retrying} retrying · {d.jobs.failedLastDay} gave
                up today
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Server errors in the last hour
              </p>
              <p className="pb-stat">{d.serverErrorsLastHour}</p>
              <p className="pb-muted" style={{ margin: 0 }}>
                Rejected webhooks:{" "}
                {Object.entries(d.webhooks)
                  .map(([k, n]) => `${k} ${n}`)
                  .join(", ") || "none"}
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Last backup restore test
              </p>
              <p className="pb-stat">
                {d.lastRestoreTest ? formatDate(d.lastRestoreTest.at) : "Not yet"}
              </p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {d.lastRestoreTest
                  ? `${d.lastRestoreTest.detail.tables ?? 0} tables, ${d.lastRestoreTest.detail.rows ?? 0} rows checked`
                  : "Run the restore drill before the first client goes live."}
              </p>
            </div>
            <div className="pb-card">
              <p className="pb-muted" style={{ margin: 0 }}>
                Last backup to Backblaze B2
              </p>
              <p className="pb-stat">{d.lastBackup ? formatDate(d.lastBackup.at) : "Not yet"}</p>
              <p className="pb-muted" style={{ margin: 0 }}>
                {d.lastBackup
                  ? `Database ${((d.lastBackup.detail.dumpBytes ?? 0) / 1024 / 1024).toFixed(1)} MB, ${d.lastBackup.detail.filesTotal ?? 0} files (${d.lastBackup.detail.filesCopied ?? 0} new or changed)`
                  : "Set up the nightly backup service before the first client goes live."}
              </p>
              {d.lastBackupFailure &&
              (!d.lastBackup || d.lastBackupFailure.at > d.lastBackup.at) ? (
                <p role="alert" style={{ margin: 0 }}>
                  The last attempt failed on {formatDate(d.lastBackupFailure.at)}:{" "}
                  {d.lastBackupFailure.detail.error ?? "no reason given"}
                </p>
              ) : null}
            </div>
          </section>

          <section aria-labelledby="setup-h" className="pb-card pb-stack">
            <h2 id="setup-h">Setup</h2>
            <ul className="pb-list" style={{ margin: 0 }}>
              {Object.entries(d.providers).map(([k, v]) => (
                <li key={k}>
                  {PROVIDER[k] ?? k}: {v}
                </li>
              ))}
              <li>Privacy policy: {d.legal.privacyUrl ?? "not set"}</li>
              <li>Terms of use: {d.legal.termsUrl ?? "not set"}</li>
            </ul>
          </section>

          <section aria-labelledby="fail-h" className="pb-stack">
            <h2 id="fail-h">Jobs that gave up (last 7 days)</h2>
            {!d.jobs.recentFailures.length ? (
              <p>None.</p>
            ) : (
              <table className="pb-table pb-table--stack">
                <thead>
                  <tr>
                    <th scope="col">When</th>
                    <th scope="col">Job</th>
                    <th scope="col">Tries</th>
                    <th scope="col">Last error</th>
                  </tr>
                </thead>
                <tbody>
                  {d.jobs.recentFailures.map((f) => (
                    <tr key={f.id}>
                      <td data-label="When">{formatDate(f.failedAt)}</td>
                      <td data-label="Job">{f.kind}</td>
                      <td data-label="Tries">{f.attempts}</td>
                      <td data-label="Last error" style={{ overflowWrap: "anywhere" }}>
                        {f.error ?? "None recorded"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section aria-labelledby="alerts-h" className="pb-stack">
            <h2 id="alerts-h">Alerts sent (last 7 days)</h2>
            {!d.alerts.length ? (
              <p>None.</p>
            ) : (
              <ul className="pb-list">
                {d.alerts.map((a) => (
                  <li key={a.key + a.at}>
                    {formatDate(a.at)}: {a.detail.title ?? a.key}
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
      )}
    </Shell>
  );
}

export default function Page() {
  return (
    <SessionGate>
      <SystemHealth />
    </SessionGate>
  );
}
