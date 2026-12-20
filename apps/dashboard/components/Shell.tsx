"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import type { ReactNode } from "react";
import { signOut, useSession } from "@/lib/session";

/** Header with the workspace switcher; studio admins also get the studio link. */
export function Shell({ children, current }: { children: ReactNode; current?: string }) {
  const { me } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const workspaces = me.memberships.filter((m) => m.role !== "member");

  return (
    <>
      <a className="pb-skip" href="#main">
        Skip to main content
      </a>
      <header style={{ borderBottom: "1px solid var(--pb-line)", background: "var(--pb-paper)" }}>
        <div
          className="pb-container pb-row"
          style={{ justifyContent: "space-between", minHeight: 64 }}
        >
          <Link
            href="/"
            style={{
              fontFamily: "var(--pb-font-display)",
              fontWeight: 600,
              fontSize: "1.2rem",
              color: "var(--pb-ink)",
              textDecoration: "none",
            }}
          >
            Proof <span style={{ color: "var(--pb-orange)" }}>&amp;</span> Batter
          </Link>
          <nav aria-label="Main" className="pb-row">
            {me.user.isStudioAdmin && (
              <Link
                href="/studio"
                aria-current={pathname.startsWith("/studio") ? "page" : undefined}
                className="pb-button pb-button--quiet"
              >
                Studio
              </Link>
            )}
            {workspaces.length > 1 && (
              <label className="pb-row" style={{ gap: 6 }}>
                <span className="pb-muted" style={{ fontSize: "0.875rem" }}>
                  Workspace
                </span>
                <select
                  className="pb-select"
                  style={{ width: "auto" }}
                  value={current ?? ""}
                  onChange={(e) => e.target.value && router.push(`/w/${e.target.value}`)}
                >
                  <option value="">Choose…</option>
                  {workspaces.map((w) => (
                    <option key={w.slug} value={w.slug}>
                      {w.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          </nav>
        </div>
      </header>
      <main id="main" className="pb-container" style={{ paddingTop: 32, paddingBottom: 64 }}>
        {children}
      </main>
    </>
  );
}
