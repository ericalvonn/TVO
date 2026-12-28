"use client";

import { use, useEffect, useState } from "react";
import { PublicPage, Widget } from "@/lib/public";

/** The giving page: the same donation widget organizations embed on their own sites. */
function Give({ name }: { name: string }) {
  const [thanks, setThanks] = useState(false);
  useEffect(() => {
    setThanks(new URLSearchParams(window.location.search).has("thanks"));
  }, []);
  if (thanks)
    return (
      <div className="pb-stack">
        <h1>Thank you</h1>
        <div className="pb-alert pb-alert--success" role="status">
          Your gift to {name} is on its way. A receipt will arrive by email once the payment is
          confirmed.
        </div>
      </div>
    );
  // The widget's own heading is an h2, as on a client's site; the page needs its h1.
  return <h1 className="pb-sr">Give to {name}</h1>;
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org } = use(params);
  return (
    <PublicPage slug={org}>
      {(o) => (
        <>
          <Give name={o.name} />
          <Widget name="donate" attrs={{ org, heading: `Give to ${o.name}` }} />
        </>
      )}
    </PublicPage>
  );
}
