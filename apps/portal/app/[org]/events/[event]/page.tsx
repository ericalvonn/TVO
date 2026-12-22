"use client";

import Link from "next/link";
import { use } from "react";
import { PublicPage, Widget } from "@/lib/public";

export default function EventPage({ params }: { params: Promise<{ org: string; event: string }> }) {
  const { org: slug, event } = use(params);
  return (
    <PublicPage slug={slug}>
      {(org) => (
        <>
          <p>
            <Link href={`/${slug}/events`}>← All events at {org.name}</Link>
          </p>
          <h1 className="pb-sr">Register for an event at {org.name}</h1>
          <Widget name="events" attrs={{ org: slug, event }} />
        </>
      )}
    </PublicPage>
  );
}
