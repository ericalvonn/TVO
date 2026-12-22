"use client";

import { formatDay, formatMinutes } from "./ui";

export interface StudioSummary {
  launched: boolean;
  beforeLaunch?: boolean;
  launchDate: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  allowanceMinutes: number;
  usedMinutes: number;
  remainingMinutes: number;
  overageMinutes: number;
  overageCentsPerHour: number;
}
export function StudioMeter({ s }: { s: StudioSummary }) {
  if (!s.launched)
    return (
      <p style={{ margin: 0 }}>
        Your plan&apos;s monthly studio time starts when your site launches. Setup work before
        launch is part of onboarding and doesn&apos;t count against it.
      </p>
    );
  const pct = s.allowanceMinutes
    ? Math.min(100, Math.round((s.usedMinutes / s.allowanceMinutes) * 100))
    : 100;
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <strong>{formatMinutes(s.remainingMinutes)}</strong> left of{" "}
        {formatMinutes(s.allowanceMinutes)} this month
        {s.periodEnd ? ` (resets ${formatDay(s.periodEnd)})` : ""}.
      </p>
      <div
        className="pb-meter"
        role="img"
        aria-label={`${formatMinutes(s.usedMinutes)} used of ${formatMinutes(s.allowanceMinutes)}`}
      >
        <span style={{ width: `${pct}%` }} />
      </div>
      {s.overageMinutes > 0 && (
        <p className="pb-muted" style={{ margin: 0 }}>
          {formatMinutes(s.overageMinutes)} of approved extra time used this month.
        </p>
      )}
    </div>
  );
}

export interface WorkRequest {
  id: string;
  title: string;
  details: string;
  status: string;
  estimateMinutes: number | null;
  scopeNote: string | null;
  overage: {
    estimatedMinutes: number;
    approvedMinutes: number;
    rateCentsPerHour: number;
    estimatedCents: number;
  };
  approval: { kind: string | null; text: string | null; at: string | null } | null;
  closedReason: string | null;
  requestedBy: string | null;
  org: { slug: string; name: string };
  createdAt: string;
}
export interface TimeEntry {
  id: string;
  workDate: string;
  minutes: number;
  category: "onboarding" | "plan";
  allowanceMinutes: number;
  overageMinutes: number;
  description: string;
  request: string | null;
  voided: boolean;
  voidReason: string | null;
}

export const STATUS: Record<string, string> = {
  requested: "Waiting for the studio to scope it",
  awaiting_approval: "Needs your approval",
  approved: "Approved",
  in_progress: "In progress",
  done: "Done",
  declined: "Declined",
  cancelled: "Cancelled",
};

export function approvalText(name: string, r: WorkRequest) {
  const rate = (r.overage.rateCentsPerHour / 100).toFixed(2);
  const total = (r.overage.estimatedCents / 100).toFixed(2);
  return `I, ${name || "[your full name]"}, approve up to ${r.overage.estimatedMinutes} minutes of studio time beyond our plan for "${r.title}", at $${rate} per hour (up to $${total}).`;
}
