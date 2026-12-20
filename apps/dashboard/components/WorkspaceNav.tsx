"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import type { OrgInfo } from "@/lib/useOrg";
import { Alert } from "./ui";

export function WorkspaceHeader({
  info,
  isStudioAdmin,
}: {
  info: OrgInfo;
  isStudioAdmin: boolean;
}) {
  const pathname = usePathname();
  const base = `/w/${info.org.slug}`;
  const canManage = isStudioAdmin || info.myRole === "owner" || info.myRole === "manager";
  const links = [
    { href: base, label: "Briefing" },
    ...(canManage ? [{ href: `${base}/people`, label: "People" }] : []),
  ];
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
      <p className="pb-eyebrow">{info.org.name}</p>
      <nav aria-label="Workspace" className="pb-row">
        {links.map((l) => (
          <Link
            key={l.href}
            href={l.href}
            className="pb-button pb-button--quiet"
            aria-current={pathname === l.href ? "page" : undefined}
            style={pathname === l.href ? { background: "var(--pb-cream)" } : undefined}
          >
            {l.label}
          </Link>
        ))}
      </nav>
    </div>
  );
}
