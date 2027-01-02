"use client";

import { formatDate } from "./ui";

export interface AuditEntry {
  id: string;
  action: string;
  actorKind: string;
  actorEmail: string | null;
  orgSlug?: string | null;
  reason: string | null;
  metadata: Record<string, unknown>;
  at: string;
}

const ACTIONS: Record<string, string> = {
  "organization.created": "Organization created",
  "organization.updated": "Organization settings changed",
  "membership.invited": "Person invited",
  "membership.role_changed": "Role changed",
  "membership.removed": "Person removed",
  "support.started": "Studio support access opened",
  "support.ended": "Studio support access closed",
  "auth.signed_in": "Signed in",
  "auth.two_factor_enabled": "Two-factor sign-in turned on",
  "auth.two_factor_verified": "Two-factor code entered",
  "auth.recovery_code_used": "Recovery code used",
  "org.exported": "Full export downloaded",
  "contact.sensitive_viewed": "Sensitive contact notes viewed",
  "item.sensitive_viewed": "Sensitive case notes viewed",
  "event.roster_viewed": "Event roster viewed",
  "activity.shared": "Note shared with the person",
  "contact.merged": "Contacts merged",
  "contact.portal_invited": "Invited to the portal",
  "consent.recorded": "Consent recorded",
  "import.contacts": "Contacts imported",
  "import.items": "Records imported",
  "calendar.connected": "Calendar connected",
  "calendar.disconnected": "Calendar disconnected",
  "campaign.approved": "Email campaign approved",
  "campaign.cancelled": "Email campaign cancelled",
  "email.settings_changed": "Email settings changed",
  "email.suppression_lifted": "Emailing a bounced address again",
  "booking.settings_changed": "Booking settings changed",
  "form.saved": "Form saved",
  "invoice.sent": "Invoice sent",
  "invoice.voided": "Invoice voided",
  "estimate.invoiced": "Estimate turned into an invoice",
  "donation.recorded": "Gift recorded",
  "portal_domain.added": "Portal address added",
  "portal_domain.removed": "Portal address removed",
  "payments_account.connect_started": "Payment account connection started",
  "payments_account.disconnected": "Payment account disconnected",
  "subscription.started": "Plan started",
  "subscription.cancelled": "Plan cancelled",
  "billing_invoice.created": "Proof & Batter invoice issued",
  "billing_invoice.marked_paid": "Proof & Batter invoice marked paid",
  "billing_invoice.voided": "Proof & Batter invoice voided",
  "sms_registration.updated": "Texting registration updated",
  "automation.updated": "Automation changed",
  "portfolio.exported": "Portfolio exported",
  "response.approved": "Application answer approved",
  "application.handed_to_studio": "Application handed to the studio",
  "task.handed_to_studio": "Task handed to the studio",
  "roadmap.approved": "Roadmap approved",
  "roadmap.edited": "Roadmap edited",
  "profile.applied": "Operating Profile applied",
  "service_request.created": "Studio request made",
  "service_request.scoped": "Studio request scoped",
  "service_request.approved": "Studio request approved",
  "service_request.done": "Studio request done",
  "studio_time.voided": "Studio time entry voided",
};

function detail(e: AuditEntry): string {
  const m = e.metadata as Record<string, string>;
  if (e.action === "membership.role_changed") return `${m.from} → ${m.to}`;
  if (e.action === "membership.invited") return `${m.email} as ${m.role}`;
  if (e.action === "organization.updated")
    return Object.keys((m as unknown as { changes?: object }).changes ?? {}).join(", ");
  return e.reason ?? "";
}

export function AuditList({
  entries,
  showOrg = false,
}: {
  entries: AuditEntry[];
  showOrg?: boolean;
}) {
  if (!entries.length) return <p className="pb-muted">Nothing recorded yet.</p>;
  return (
    <table className="pb-table pb-table--stack">
      <thead>
        <tr>
          <th scope="col">When</th>
          {showOrg && <th scope="col">Organization</th>}
          <th scope="col">What</th>
          <th scope="col">Who</th>
          <th scope="col">Details</th>
        </tr>
      </thead>
      <tbody>
        {entries.map((e) => (
          <tr key={e.id}>
            <td data-label="When">{formatDate(e.at)}</td>
            {showOrg && <td data-label="Organization">{e.orgSlug ?? "Platform"}</td>}
            <td data-label="What">{ACTIONS[e.action] ?? e.action}</td>
            <td data-label="Who">
              {e.actorEmail ??
                (e.actorKind === "studio_admin" ? "Proof & Batter studio" : e.actorKind)}
            </td>
            <td data-label="Details">{detail(e)}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
