"use client";

import Link from "next/link";
import { use, useState } from "react";
import { Shell } from "@/components/Shell";
import {
  StudioMeter,
  type StudioSummary,
  type TimeEntry,
  type WorkRequest,
} from "@/components/Studio";
import { StudioQueue } from "@/components/StudioQueue";
import {
  Alert,
  Field,
  Messages,
  Select,
  formatDay,
  formatMinutes,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { SessionGate } from "@/lib/session";

interface Work {
  summary: StudioSummary;
  requests: WorkRequest[];
  entries: TimeEntry[];
}

function OrgWork({ slug }: { slug: string }) {
  const { data, error, reload } = useApi<Work>(`/api/studio/orgs/${slug}/work`);
  const today = new Date().toISOString().slice(0, 10);
  const [t, setT] = useState({ requestId: "", minutes: "", workDate: today, description: "" });
  const [voidReason, setVoidReason] = useState("");
  const act = useAction();
  const loggable =
    data?.requests.filter((r) => ["approved", "in_progress", "done"].includes(r.status)) ?? [];
  return (
    <Shell>
      <p>
        <Link href={`/studio/orgs/${slug}`}>← Organization</Link>
      </p>
      <p className="pb-eyebrow">{data?.requests[0]?.org.name ?? slug}</p>
      <h1>Studio work and time</h1>
      {error && <Alert kind="error">{error.message}</Alert>}
      <Messages error={act.error} done={act.done} />
      {data && (
        <div className="pb-split" style={{ marginTop: 16 }}>
          <div className="pb-stack">
            <section aria-labelledby="req-h">
              <h2 id="req-h">Requests</h2>
              <StudioQueue
                requests={data.requests}
                showOrg={false}
                onChanged={() => void reload()}
              />
            </section>
            <section aria-labelledby="log-h">
              <h2 id="log-h">Time log</h2>
              <table className="pb-table pb-table--stack">
                <thead>
                  <tr>
                    <th scope="col">Date</th>
                    <th scope="col">Work</th>
                    <th scope="col">Time</th>
                    <th scope="col">Counted</th>
                    <th scope="col">
                      <span className="pb-sr">Actions</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {data.entries.map((e) => (
                    <tr key={e.id} style={e.voided ? { opacity: 0.6 } : undefined}>
                      <td data-label="Date">{formatDay(e.workDate)}</td>
                      <td data-label="Work">
                        {e.description}
                        {e.request && <span className="pb-muted"> · {e.request}</span>}
                      </td>
                      <td data-label="Time">{formatMinutes(e.minutes)}</td>
                      <td data-label="Counted">
                        {e.voided
                          ? `Removed: ${e.voidReason}`
                          : e.category === "onboarding"
                            ? "Onboarding"
                            : `${e.allowanceMinutes} plan / ${e.overageMinutes} extra`}
                      </td>
                      <td>
                        {!e.voided && (
                          <button
                            type="button"
                            className="pb-link-button"
                            disabled={voidReason.trim().length < 5}
                            onClick={() =>
                              void act.run(async () => {
                                await api(`/api/studio/time/${e.id}/void`, {
                                  body: { reason: voidReason },
                                });
                                setVoidReason("");
                                await reload();
                              }, "Entry removed from the count.")
                            }
                          >
                            Remove<span className="pb-sr"> entry from {e.workDate}</span>
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <div style={{ maxWidth: 420, marginTop: 12 }}>
                <Field
                  label="Reason for removing an entry"
                  hint="Needed before Remove works. Entries are never deleted, only taken out of the count."
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                />
              </div>
            </section>
          </div>
          <div className="pb-stack">
            <section className="pb-card" aria-labelledby="month-h">
              <h2 id="month-h">This month</h2>
              <StudioMeter s={data.summary} />
            </section>
            <form
              className="pb-card pb-stack"
              aria-labelledby="time-h"
              onSubmit={(e) => {
                e.preventDefault();
                void act.run(async () => {
                  const r = await api<{ category: string; overageMinutes: number }>(
                    `/api/studio/orgs/${slug}/time`,
                    {
                      body: {
                        requestId: t.requestId || null,
                        minutes: Number(t.minutes),
                        workDate: t.workDate,
                        description: t.description,
                      },
                    },
                  );
                  setT({ ...t, minutes: "", description: "" });
                  await reload();
                  return r.category === "onboarding"
                    ? "Logged as onboarding."
                    : r.overageMinutes
                      ? `Logged. ${r.overageMinutes} minutes count against the approved extra time.`
                      : "Logged against their plan.";
                });
              }}
            >
              <h2 id="time-h">Log time</h2>
              <Select
                label="For request"
                value={t.requestId}
                onChange={(e) => setT({ ...t, requestId: e.target.value })}
              >
                <option value="">General plan work</option>
                {loggable.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </Select>
              <Field
                label="Minutes"
                type="number"
                min={1}
                max={1440}
                value={t.minutes}
                onChange={(e) => setT({ ...t, minutes: e.target.value })}
              />
              <Field
                label="Date"
                type="date"
                value={t.workDate}
                onChange={(e) => setT({ ...t, workDate: e.target.value })}
              />
              <Field
                label="What was done"
                value={t.description}
                onChange={(e) => setT({ ...t, description: e.target.value })}
              />
              <div>
                <button
                  type="submit"
                  className="pb-button"
                  disabled={!Number(t.minutes) || !t.description.trim() || act.busy}
                >
                  Log time
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <SessionGate>
      <OrgWork slug={slug} />
    </SessionGate>
  );
}
