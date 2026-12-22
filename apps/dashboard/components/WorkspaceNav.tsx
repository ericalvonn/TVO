"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { OrgInfo } from "@/lib/useOrg";
import { Alert } from "./ui";

export function canManage(info: OrgInfo, isStudioAdmin: boolean) {
  return (
    info.myRole === "owner" ||
    info.myRole === "manager" ||
    (isStudioAdmin && !info.myRole && info.supportSessionId !== null)
  );
}

export function WorkspaceHeader({
  info,
  isStudioAdmin,
}: {
  info: OrgInfo;
  isStudioAdmin: boolean;
}) {
  const pathname = usePathname();
  const base = `/w/${info.org.slug}`;
  const manage = canManage(info, isStudioAdmin);
  const labels = info.org.labels;
  const has = (m: string) => info.entitlements.modules.includes(m);
  const bookable = manage || info.myRole === "staff";
  const links = [
    { href: base, label: "Briefing", exact: true },
    ...(manage ? [{ href: `${base}/roadmap`, label: "Roadmap" }] : []),
    { href: `${base}/contacts`, label: labels.contacts ?? "Contacts" },
    { href: `${base}/items`, label: labels.items ?? "Cases" },
    ...(has("booking") && info.myRole !== "volunteer"
      ? [{ href: `${base}/appointments`, label: "Appointments" }]
      : []),
    ...(has("events") ? [{ href: `${base}/events`, label: "Events" }] : []),
    ...(has("messaging") && info.myRole !== "volunteer" && info.myRole !== "member"
      ? [{ href: `${base}/inbox`, label: "Inbox" }]
      : []),
    ...((has("proof_room_vault") || has("credit_tracker")) && (manage || info.myRole === "staff")
      ? [{ href: `${base}/proof`, label: "Proof Room" }]
      : []),
    ...(has("email_campaigns") && manage ? [{ href: `${base}/campaigns`, label: "Email" }] : []),
    ...(has("invoices") && manage ? [{ href: `${base}/invoices`, label: "Invoices" }] : []),
    ...(has("donations") && info.org.type === "nonprofit" && manage
      ? [{ href: `${base}/donations`, label: "Gifts" }]
      : []),
    ...(has("booking") && bookable ? [{ href: `${base}/booking`, label: "Booking setup" }] : []),
    ...(has("sms") && manage ? [{ href: `${base}/texting`, label: "Texting" }] : []),
    ...(manage ? [{ href: `${base}/automations`, label: "Automations" }] : []),
    ...(has("monthly_report") && manage ? [{ href: `${base}/reports`, label: "Reports" }] : []),
    ...(manage
      ? [
          { href: `${base}/studio-work`, label: "Studio work" },
          { href: `${base}/settings`, label: "Settings" },
          { href: `${base}/people`, label: "People" },
          ...(info.myRole === "owner" || isStudioAdmin
            ? [
                { href: `${base}/billing`, label: "Billing" },
                { href: `${base}/activity`, label: "Activity log" },
              ]
            : []),
        ]
      : []),
  ];
  const isCurrent = (l: { href: string; exact?: boolean }) =>
    l.exact ? pathname === l.href : pathname === l.href || pathname.startsWith(`${l.href}/`);
  return (
    <div className="pb-stack" style={{ marginBottom: 24 }}>
      {!info.myRole && isStudioAdmin && (
        <Alert kind="info">
          You&apos;re viewing {info.org.name} as Proof &amp; Batter studio staff
          {info.supportSessionId
            ? " with support access. Your actions are logged."
            : ". Open support access from the studio to see their records."}
        </Alert>
      )}
      <p className="pb-eyebrow" style={{ margin: 0 }}>
        {info.org.name}
      </p>
      <nav aria-label="Workspace" className="pb-row" style={{ gap: 4 }}>
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="pb-button pb-button--quiet"
            aria-current={isCurrent(l) ? "page" : undefined}
            style={
              isCurrent(l) ? { background: "var(--pb-cream)" } : { borderColor: "transparent" }
            }
          >
            {l.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
