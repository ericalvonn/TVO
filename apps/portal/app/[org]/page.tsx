"use client";

import Link from "next/link";
import { use } from "react";
import { NotConnected, PortalPage, usePortal, when } from "@/lib/portal";
import { Icon } from "@/lib/icon";
import { MyAppointments, MyRegistrations } from "@/lib/schedule-home";
import { MyMoneySummary } from "@/lib/money-home";

interface Home {
  people: { id: string; name: string; isMinor: boolean }[];
  requests: {
    ref: string;
    title: string;
    status: string;
    open: boolean;
    for: string;
    submittedAt: string;
    updatedAt: string;
  }[];
  forms: { slug: string; title: string; intro: string }[];
  messaging: boolean;
}

function HomeBody({
  slug,
  orgName,
  itemsLabel,
}: {
  slug: string;
  orgName: string;
  itemsLabel: string;
}) {
  const { data, error } = usePortal<Home>(slug, `/api/portal/${slug}/home`);
  if (error)
    return error.status === 404 ? (
      <NotConnected name={orgName} />
    ) : (
      <div className="pb-alert pb-alert--error" role="alert">
        {error.message}
      </div>
    );
  if (!data) return <p role="status">Loading…</p>;
  const first = data.people[0]?.name.split(" ")[0];
  const open = data.requests.filter((r) => r.open);
  const closed = data.requests.filter((r) => !r.open);
  const several = data.people.length > 1;
  const list = (rs: Home["requests"]) => (
    <ul className="pb-list">
      {rs.map((r) => (
        <li key={r.ref} className="p-row">
          <span className="p-tile">
            <Icon name="box" />
          </span>
          <div>
            <Link href={`/${slug}/requests/${r.ref}`}>
              <strong>{r.title}</strong>
            </Link>
            <p className="pb-muted">
              Reference {r.ref}
              {several ? ` · for ${r.for}` : ""} · sent {when(r.submittedAt)}
            </p>
          </div>
          <span className="pb-badge">{r.status}</span>
        </li>
      ))}
    </ul>
  );
  return (
    <>
      <section className="p-hero" aria-labelledby="h-hi">
        <p>{orgName}</p>
        <h1 id="h-hi">Welcome{first ? `, ${first}` : ""}</h1>
        {data.messaging && (
          <Link className="pb-button" href={`/${slug}/messages`}>
            Messages and email preferences
          </Link>
        )}
      </section>
      <div className="p-cols">
        <div>
          <section aria-labelledby="h-open" className="pb-card">
            <h2 id="h-open">Your {itemsLabel}</h2>
            {open.length ? (
              list(open)
            ) : (
              <p style={{ margin: 0 }}>You have nothing open right now.</p>
            )}
          </section>
          <MyMoneySummary slug={slug} />
          <MyRegistrations slug={slug} />
          {closed.length > 0 && (
            <section aria-labelledby="h-closed" className="pb-card">
              <h2 id="h-closed">Finished</h2>
              {list(closed)}
            </section>
          )}
        </div>
        <div>
          <MyAppointments slug={slug} />
          {data.forms.length > 0 && (
            <section aria-labelledby="h-new" className="pb-card">
              <h2 id="h-new">Need something?</h2>
              <ul className="pb-list">
                {data.forms.map((f) => (
                  <li key={f.slug}>
                    <Link className="pb-button pb-button--accent" href={`/${slug}/forms/${f.slug}`}>
                      {f.title}
                    </Link>
                    {f.intro && (
                      <p className="pb-muted" style={{ margin: "8px 0 0" }}>
                        {f.intro}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      </div>
      {several && (
        <p className="pb-muted" style={{ marginTop: 24 }}>
          You can see requests for {data.people.map((p) => p.name).join(", ")}.
        </p>
      )}
    </>
  );
}

export default function PortalHome({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  return (
    <PortalPage slug={slug} wide>
      {(org) => (
        <HomeBody
          slug={slug}
          orgName={org.name}
          itemsLabel={(org.labels.items ?? "requests").toLowerCase()}
        />
      )}
    </PortalPage>
  );
}
