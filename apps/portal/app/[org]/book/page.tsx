"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, use } from "react";
import { PublicPage, Widget } from "@/lib/public";

function Book({ slug }: { slug: string }) {
  const service = useSearchParams().get("service") ?? undefined;
  return <Widget name="booking" attrs={{ org: slug, service }} />;
}

export default function BookPage({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  return (
    <PublicPage slug={slug}>
      {(org) => (
        <>
          <h1>Book a time with {org.name}</h1>
          <Suspense>
            <Book slug={slug} />
          </Suspense>
        </>
      )}
    </PublicPage>
  );
}
