"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { api } from "@/lib/api";
import { signOut, useSession } from "@/lib/session";
import type { OrgInfo } from "@/lib/useOrg";
import { Icon } from "./Icon";
import { LegalFooter } from "./LegalFooter";
import { ThemeSwitch } from "./Theme";
import {
  STUDIO_MENU,
  canManage,
  isCurrent,
  workspaceMenu,
  type NavCounts,
  type NavLink,
} from "./WorkspaceNav";

const Brand = () => (
  <Link href="/" className="d-brand">
    <span>Proof</span>
    <img src="/ampersand-small.webp" alt="&amp;" width={96} height={90} />
    <span>Batter</span>
  </Link>
);

// The numbers beside the menu, kept between pages while they load again.
const lastCounts = new Map<string, NavCounts>();

/**
 * The frame around every signed-in page: the menu at the side (a bottom bar and a
 * full menu on phones), and the light and dark switch. `org` shows a workspace's
 * menu; without it, studio admins get the studio's.
 */
export function Shell({
  children,
  current,
  org,
}: {
  children: ReactNode;
  current?: string;
  org?: OrgInfo | null;
}) {
  const { me } = useSession();
  const router = useRouter();
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  // The phone's button and the tablet's: whichever shows takes the focus back.
  const openRef = useRef<HTMLButtonElement>(null);
  const menuRef = useRef<HTMLButtonElement>(null);
  const [counts, setCounts] = useState<NavCounts | null>(
    (current && lastCounts.get(current)) || null,
  );
  const workspaces = me.memberships.filter((m) => m.role !== "member");
  const inStudio = !current && me.user.isStudioAdmin;
  const groups = org
    ? workspaceMenu(org, me.user.isStudioAdmin, counts)
    : inStudio
      ? STUDIO_MENU
      : [];
  const tabs = groups
    .flatMap((g) => g.links)
    .filter((l) => l.tab)
    .slice(0, 3);
  const links = groups.flatMap((g) => g.links);
  const here = links.find((l) => isCurrent(l, pathname));
  const contacts = org && links.find((l) => l.href.endsWith("/contacts"));
  const inbox = org && links.find((l) => l.href.endsWith("/inbox"));
  const who = me.user.name || me.user.email;
  const initials = who
    .split(/[\s@.]+/)
    .slice(0, 2)
    .map((w) => w.charAt(0).toUpperCase())
    .join("");
  const place = org ? org.org.name : "Studio";
  const manage = org ? canManage(org, me.user.isStudioAdmin) : false;
  const slug = org?.org.slug;

  useEffect(() => {
    if (!slug) return;
    let on = true;
    api<NavCounts>(`/api/orgs/${slug}/counts`).then(
      (c) => {
        lastCounts.set(slug, c);
        if (on) setCounts(c);
      },
      () => undefined,
    );
    return () => {
      on = false;
    };
  }, [slug, pathname]);

  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    window.addEventListener("keydown", key);
    return () => {
      window.removeEventListener("keydown", key);
      menuRef.current?.focus();
      openRef.current?.focus();
    };
  }, [open]);

  const item = (l: NavLink) => (
    <Link
      href={l.href}
      className="d-link"
      title={l.label}
      aria-current={isCurrent(l, pathname) ? "page" : undefined}
      onClick={() => setOpen(false)}
    >
      <Icon name={l.icon} />
      <span>{l.label}</span>
      {l.count ? <span className="d-count">{l.count}</span> : null}
    </Link>
  );

  return (
    <>
      <a className="pb-skip" href="#main">
        Skip to main content
      </a>
      <div className="d-frame">
        <div className="d-side" data-open={open} id="menu">
          <Brand />
          <button
            type="button"
            ref={closeRef}
            className="pb-button pb-button--quiet d-close"
            onClick={() => setOpen(false)}
          >
            Close menu
          </button>
          {(org || inStudio) && (
            <p className="d-place">
              <span aria-hidden="true">{place.charAt(0).toUpperCase()}</span>
              {place}
            </p>
          )}
          {(workspaces.length > 1 ||
            (me.user.isStudioAdmin && current && workspaces.length > 0)) && (
            <label className="d-switch">
              <span className="pb-sr">Workspace</span>
              <select
                className="pb-select"
                value={current ?? ""}
                onChange={(e) => e.target.value && router.push(`/w/${e.target.value}`)}
              >
                <option value="">Choose a workspace</option>
                {current && org && !workspaces.some((w) => w.slug === current) && (
                  <option value={current}>{org.org.name}</option>
                )}
                {workspaces.map((w) => (
                  <option key={w.slug} value={w.slug}>
                    {w.name}
                  </option>
                ))}
              </select>
            </label>
          )}
          <nav className="d-nav" aria-label={org ? "Workspace" : "Main"}>
            {me.user.isStudioAdmin && current && (
              <ul>
                <li>{item({ href: "/studio", label: "Back to the studio", icon: "door" })}</li>
              </ul>
            )}
            {groups.map((g) => (
              <div key={g.label ?? "home"}>
                {g.label && <h2>{g.label}</h2>}
                <ul>
                  {g.links.map((l) => (
                    <li key={l.href}>{item(l)}</li>
                  ))}
                </ul>
              </div>
            ))}
          </nav>
          {org && manage && (
            <Link className="d-upgrade" title="Upgrade" href={`/w/${org.org.slug}/orders`}>
              <strong>
                <Icon name="up" />
                Upgrade
              </strong>
              {org.plan
                ? `You’re on ${org.plan.name}. Get more, once or every month.`
                : "Get more from your studio."}
            </Link>
          )}
          <div className="d-person">
            <span className="d-avatar" aria-hidden="true">
              {initials}
            </span>
            <div>
              <p>{who}</p>
              <button type="button" onClick={() => void signOut()}>
                Sign out
              </button>
            </div>
          </div>
        </div>
        <div className="d-main" inert={open}>
          <header className="d-topbar">
            {groups.length > 0 && (
              <button
                type="button"
                ref={menuRef}
                className="pb-button pb-button--quiet d-menu"
                aria-expanded={open}
                aria-controls="menu"
                onClick={() => setOpen(true)}
              >
                <Icon name="menu" />
                Everything
              </button>
            )}
            {org || inStudio ? (
              <p className="d-crumb">
                {here ? <span>{place} / </span> : place}
                {here && <b>{here.label}</b>}
              </p>
            ) : (
              <div className="d-crumb">
                <Brand />
              </div>
            )}
            {contacts && (
              <form
                className="d-search"
                role="search"
                aria-label={contacts.label}
                onSubmit={(e) => {
                  e.preventDefault();
                  const q = String(new FormData(e.currentTarget).get("q") ?? "").trim();
                  router.push(`${contacts.href}${q ? `?q=${encodeURIComponent(q)}` : ""}`);
                }}
              >
                <Icon name="search" />
                <input
                  type="search"
                  name="q"
                  aria-label={`Search ${contacts.label.toLowerCase()}`}
                  placeholder={`Search ${contacts.label.toLowerCase()}…`}
                />
              </form>
            )}
            {inbox && (
              <Link
                className="d-bell"
                href={inbox.href}
                aria-label={inbox.count ? `Inbox, ${inbox.count} unread` : "Inbox"}
              >
                <Icon name="bell" />
                {inbox.count ? <i /> : null}
              </Link>
            )}
            <ThemeSwitch />
            <span className="d-avatar" aria-hidden="true">
              {initials}
            </span>
          </header>
          <main id="main">{children}</main>
          <LegalFooter />
          {(tabs.length > 0 || !current) && (
            <nav className="d-tabs" aria-label="Quick menu">
              {tabs.map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  aria-current={isCurrent(l, pathname) ? "page" : undefined}
                >
                  <Icon name={l.icon} />
                  {l.label}
                </Link>
              ))}
              <button
                type="button"
                ref={openRef}
                aria-expanded={open}
                aria-controls="menu"
                onClick={() => setOpen(true)}
              >
                <Icon name="menu" />
                Everything
              </button>
            </nav>
          )}
        </div>
      </div>
    </>
  );
}
