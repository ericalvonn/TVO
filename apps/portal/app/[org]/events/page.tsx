"use client";

import { use } from "react";
import { PublicPage, Widget } from "@/lib/public";

export default function EventsPage({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  return (
    <PublicPage slug={slug}>
      {(org) => (
        <>
          <h1 className="pb-sr">Events at {org.name}</h1>
          <Widget name="events" attrs={{ org: slug }} />
        </>
      )}
    </PublicPage>
  );
}
