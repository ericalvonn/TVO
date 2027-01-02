"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { forgetAreas, useAreas, type Areas } from "./areas";
import { BrandedPage, type PublicOrg } from "./brand";
import { Icon, type IconName } from "./icon";

export class PortalError extends Error {
  constructor(
    public status: number,
    message: string,
    public issues?: { path: string; message: string }[],
    public code?: string,
  ) {
    super(message);
  }
}

export async function call<T>(path: string, body?: unknown): Promise<T> {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  const data = res.headers.get("content-type")?.includes("json") ? await res.json() : null;
  if (!res.ok)
    throw new PortalError(
      res.status,
      data?.message ?? "Something went wrong. Please try again.",
      data?.issues,
      data?.error,
    );
  return data as T;
}

/** Loads a portal path; sends signed-out visitors to sign in. */
export function usePortal<T>(slug: string, path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<PortalError | null>(null);
  const load = useCallback(async () => {
    try {
      setData(await call<T>(path));
    } catch (e) {
      if (e instanceof PortalError && e.status === 401) window.location.href = `/${slug}/sign-in`;
      else if (e instanceof PortalError && e.code === "password_needed")
        window.location.href = `/${slug}/create-password`;
      else setError(e instanceof PortalError ? e : new PortalError(0, "Something went wrong."));
    }
  }, [slug, path]);
  useEffect(() => {
    void load();
  }, [load]);
  return { data, error, reload: load };
}

async function signOut(slug: string) {
  forgetAreas(slug);
  await fetch("/api/auth/sign-out", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  window.location.href = `/${slug}/sign-in`;
}

/** The menu: what this organization offers, and the way out. */
export function PortalMenu({ slug, areas }: { slug: string; areas: Areas | null }) {
  const pathname = usePathname();
  const home = `/${slug}`;
  const links: [string, string, IconName][] = [[home, "Home", "home"]];
  if (areas?.booking) links.push([`${home}/book`, "Book a time", "calendar"]);
  if (areas?.events) links.push([`${home}/events`, "Events", "flag"]);
  if (areas?.invoices || areas?.donations)
    links.push([`${home}/money`, areas.invoices ? "Invoices" : "Gifts", "bill"]);
  if (areas?.messages) links.push([`${home}/messages`, "Messages", "mail"]);
  return (
    <>
      <nav aria-label="Portal" className="p-tabs">
        {links.map(([href, label, icon]) => (
          <Link
            key={href}
            href={href}
            aria-current={
              pathname === href || (href !== home && pathname.startsWith(`${href}/`))
                ? "page"
                : undefined
            }
          >
            <Icon name={icon} />
            {label}
          </Link>
        ))}
      </nav>
      <button
        type="button"
        className="pb-button pb-button--quiet p-out"
        onClick={() => void signOut(slug)}
      >
        Sign out
      </button>
    </>
  );
}

export function PortalPage({
  slug,
  wide = false,
  children,
}: {
  slug: string;
  wide?: boolean;
  children: (org: PublicOrg) => ReactNode;
}) {
  const areas = useAreas(slug, true);
  return (
    <BrandedPage slug={slug} bar={<PortalMenu slug={slug} areas={areas} />}>
      {(org) => (
        <main id="main" className={`p-main${wide ? " p-wide" : ""}`} data-menu>
          {children(org)}
        </main>
      )}
    </BrandedPage>
  );
}

export function NotConnected({ name }: { name: string }) {
  return (
    <div className="pb-alert pb-alert--info" role="status">
      This account isn&apos;t connected to {name}. If you think it should be, please contact them.
    </div>
  );
}

export function when(d: string) {
  return new Date(d).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}
