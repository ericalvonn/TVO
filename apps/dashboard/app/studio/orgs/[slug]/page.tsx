"use client";

import Link from "next/link";
import { use, useCallback, useEffect, useState, type FormEvent } from "react";
import { AuditList, type AuditEntry } from "@/components/AuditList";
import { MembersPanel } from "@/components/MembersPanel";
import { Shell } from "@/components/Shell";
import { Alert, Field, Select, formatDate } from "@/components/ui";
import { api, ApiFailure } from "@/lib/api";
import { SessionGate } from "@/lib/session";
import { StudioPortalDomain } from "@/components/StudioPortalDomain";
import { StudioOrgExtras } from "@/components/StudioOrgExtras";
import { StudioBilling } from "@/components/StudioBilling";
import { StudioTexting } from "@/components/Texting";
import type { StudioBilling as BillingData } from "@/lib/money";

interface Detail {
  org: {
    slug: string;
    name: string;
    type: string;
    status: string;
    timezone: string;
    planCode: string | null;
    moduleOverrides: Record<string, boolean>;
    launchedAt: string | null;
    widgetOrigins: string[];
    branding: Record<string, string>;
  };
  plan: { name: string; studioMinutes: number } | null;
  entitlements: { modules: string[]; limits: Record<string, number> };
  support: { id: string; reason: string; expiresAt: string } | null;
  audit: AuditEntry[];
}
interface Plan {
  code: string;
  name: string;
  modules: string[];
}

const MODULE_LABELS: Record<string, string> = {
  site_care: "Website care",
  crm: "Contacts",
  pipeline: "Cases & pipeline",
  forms: "Forms",
  files: "Files",
  portal: "Portal",
  booking: "Booking",
  calendar_sync: "Calendar sync",
  events: "Events",
  reminders: "Reminders",
  messaging: "Messages",
  email_campaigns: "Email campaigns",
  monthly_report: "Monthly report",
  seo_check: "SEO check",
  proof_room_vault: "Evidence vault",
  credit_tracker: "Credit tracker",
  roadmap_review: "Roadmap review",
  strategy_call: "Strategy call",
  managed_automations: "Managed automations",
  proof_room_portfolios: "Portfolios",
  grant_responses: "Grant & bid responses",
  weekly_checkins: "Weekly check-ins",
  invoices: "Invoices",
  donations: "Donations",
  sms: "Texting",
};

function OrgDetail({ slug }: { slug: string }) {
  const [d, setD] = useState<Detail | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [message, setMessage] = useState<{ kind: "error" | "success"; text: string } | null>(null);
  const [reason, setReason] = useState("");
  const [billing, setBilling] = useState<BillingData | null>(null);
  const [privacyUrl, setPrivacyUrl] = useState<string | null>(null);

  const loadBilling = useCallback(
    () => api<BillingData>(`/api/studio/orgs/${slug}/billing`).then(setBilling),
    [slug],
  );
  const load = useCallback(
    () =>
      Promise.all([api<Detail>(`/api/studio/orgs/${slug}`).then(setD), loadBilling()]).then(
        () => {},
      ),
    [slug, loadBilling],
  );
  useEffect(() => {
    void load();
    api<Plan[]>("/api/studio/plans").then(setPlans);
  }, [load]);

  const act = async (fn: () => Promise<unknown>, success: string) => {
    setMessage(null);
    try {
      await fn();
      setMessage({ kind: "success", text: success });
      await load();
    } catch (e) {
      setMessage({
        kind: "error",
        text:
          e instanceof ApiFailure ? (e.issues?.[0]?.message ?? e.message) : "Something went wrong.",
      });
    }
  };
  const patch = (body: unknown, success: string) =>
    act(() => api(`/api/studio/orgs/${slug}`, { method: "PATCH", body }), success);

  if (!d)
    return (
      <Shell>
        <p role="status">Loading…</p>
      </Shell>
    );
  const liveSub = !!billing?.subscription && billing.subscription.status !== "ended";
  const planModules = new Set(plans.find((p) => p.code === d.org.planCode)?.modules ?? []);

  const toggleModule = (key: string, on: boolean) => {
    const overrides = { ...d.org.moduleOverrides };
    if (on === planModules.has(key)) delete overrides[key];
    else overrides[key] = on;
    void patch({ moduleOverrides: overrides }, on ? "Module switched on." : "Module switched off.");
  };

  const startSupport = (e: FormEvent) => {
    e.preventDefault();
    void act(
      () => api(`/api/orgs/${slug}/support-sessions`, { body: { reason, minutes: 60 } }),
      "Support access is open for 60 minutes.",
    ).then(() => setReason(""));
  };

  return (
    <Shell>
      <p>
        <Link href="/studio/orgs">← All clients</Link>
      </p>
      <h1>{d.org.name}</h1>
      {message && <Alert kind={message.kind}>{message.text}</Alert>}
      <div className="pb-row">
        <Link className="pb-button pb-button--quiet" href={`/studio/orgs/${slug}/website`}>
          Their website
        </Link>
        <Link className="pb-button pb-button--quiet" href={`/studio/orgs/${slug}/roadmap`}>
          Review their roadmap
        </Link>
      </div>

      <div
        style={{
          display: "grid",
          gap: 24,
          gridTemplateColumns: "repeat(auto-fit, minmax(300px, 1fr))",
          marginTop: 24,
        }}
      >
        <section className="pb-card pb-stack" aria-labelledby="plan-h">
          <h2 id="plan-h">Plan and status</h2>
          <Select
            label="Plan"
            value={d.org.planCode ?? ""}
            disabled={liveSub}
            hint={liveSub ? "Set by their subscription. Change it under Billing." : undefined}
            onChange={(e) =>
              void patch(
                { planCode: e.target.value || null },
                "Plan updated. Modules have switched to match.",
              )
            }
          >
            <option value="">No plan</option>
            {plans.map((p) => (
              <option key={p.code} value={p.code}>
                {p.name}
              </option>
            ))}
          </Select>
          <Select
            label="Status"
            value={d.org.status}
            onChange={(e) => void patch({ status: e.target.value }, "Status updated.")}
          >
            <option value="onboarding">Onboarding</option>
            <option value="active">Active</option>
            <option value="paused">Paused</option>
            <option value="archived">Archived</option>
          </Select>
          <form
            className="pb-stack"
            onSubmit={(e) => {
              e.preventDefault();
              const branding = { ...d.org.branding };
              const url = (privacyUrl ?? branding.privacyUrl ?? "").trim();
              if (url) branding.privacyUrl = url;
              else delete branding.privacyUrl;
              void patch(
                { branding },
                url ? "Privacy policy link saved." : "Privacy policy link removed.",
              ).then(() => setPrivacyUrl(null));
            }}
          >
            <Field
              label="Their privacy policy (link)"
              hint="Shown under their website widgets and portal. Their own policy, on their site."
              type="url"
              inputMode="url"
              placeholder="https://"
              value={privacyUrl ?? d.org.branding.privacyUrl ?? ""}
              onChange={(e) => setPrivacyUrl(e.target.value)}
            />
            <div>
              <button className="pb-button pb-button--quiet" type="submit">
                Save privacy link
              </button>
            </div>
          </form>
          <p className="pb-muted" style={{ margin: 0 }}>
            Time zone: {d.org.timezone}
            {d.plan && ` · ${d.plan.studioMinutes / 60} studio hours a month`}
          </p>
        </section>

        <section className="pb-card pb-stack" aria-labelledby="support-h">
          <h2 id="support-h">Support access</h2>
          {d.support ? (
            <>
              <Alert kind="info">
                Open until {formatDate(d.support.expiresAt)}. Reason: {d.support.reason}
              </Alert>
              <Link className="pb-button" href={`/w/${slug}`}>
                Open their workspace
              </Link>
              <button
                type="button"
                className="pb-button pb-button--quiet"
                onClick={() =>
                  void act(
                    () =>
                      api(`/api/orgs/${slug}/support-sessions/${d.support!.id}/end`, { body: {} }),
                    "Support access closed.",
                  )
                }
              >
                Close support access
              </button>
            </>
          ) : (
            <form onSubmit={startSupport} className="pb-stack" noValidate>
              <p className="pb-muted" style={{ margin: 0 }}>
                Opening their records is logged with your reason, and their owner can see it.
              </p>
              <Field
                label="Why do you need access?"
                required
                minLength={10}
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                hint="At least 10 characters"
              />
              <button className="pb-button" type="submit" disabled={reason.trim().length < 10}>
                Open support access for 60 minutes
              </button>
            </form>
          )}
        </section>
      </div>

      <StudioOrgExtras
        key={`${d.org.launchedAt}-${d.org.widgetOrigins.join()}-${d.support?.id}`}
        slug={slug}
        launchedAt={d.org.launchedAt}
        widgetOrigins={d.org.widgetOrigins}
        hasSupport={d.support !== null}
        onSaved={() => void load()}
      />

      {billing && (
        <StudioBilling
          slug={slug}
          data={billing}
          reload={async () => {
            await load();
          }}
        />
      )}

      <StudioTexting slug={slug} />

      <StudioPortalDomain slug={slug} />

      <section className="pb-stack" aria-labelledby="modules-h" style={{ marginTop: 32 }}>
        <h2 id="modules-h">Modules</h2>
        <p className="pb-muted">
          Switched on by the plan. Changes here override the plan for this organization only.
        </p>
        <ul
          style={{
            listStyle: "none",
            padding: 0,
            display: "grid",
            gap: 8,
            gridTemplateColumns: "repeat(auto-fill, minmax(220px, 1fr))",
          }}
        >
          {Object.keys(MODULE_LABELS).map((key) => {
            const on = d.entitlements.modules.includes(key);
            const overridden = key in d.org.moduleOverrides;
            return (
              <li key={key}>
                <label className="pb-row" style={{ minHeight: 44, gap: 10 }}>
                  <input
                    type="checkbox"
                    checked={on}
                    onChange={(e) => toggleModule(key, e.target.checked)}
                    style={{ width: 22, height: 22 }}
                  />
                  <span>
                    {MODULE_LABELS[key]}
                    {overridden && (
                      <span className="pb-badge pb-badge--warn" style={{ marginLeft: 6 }}>
                        Override
                      </span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      </section>

      <div style={{ marginTop: 32 }}>
        <MembersPanel
          slug={slug}
          assignable={["owner", "manager", "staff", "volunteer", "member"]}
          onChange={load}
        />
      </div>

      <section aria-labelledby="audit-h" style={{ marginTop: 32 }}>
        <h2 id="audit-h">Recent activity</h2>
        <AuditList entries={d.audit} />
      </section>
    </Shell>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <SessionGate>
      <OrgDetail slug={slug} />
    </SessionGate>
  );
}
