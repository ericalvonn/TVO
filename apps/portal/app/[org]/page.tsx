"use client";

import { use, useEffect, useState } from "react";
import { BrandedPage } from "@/lib/brand";

interface Me {
  user: { name: string };
  memberships: { slug: string; role: string }[];
}

export default function PortalHome({ params }: { params: Promise<{ org: string }> }) {
  const { org: slug } = use(params);
  const [me, setMe] = useState<Me | null | "out">(null);
  useEffect(() => {
    fetch("/api/me").then(async (r) => {
      if (r.status === 401) window.location.href = `/${slug}/sign-in`;
      else setMe(r.ok ? await r.json() : "out");
    });
  }, [slug]);

  const signOut = async () => {
    await fetch("/api/auth/sign-out", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    window.location.href = `/${slug}/sign-in`;
  };

  return (
    <BrandedPage slug={slug}>
      {(org) => (
        <main id="main" className="pb-container" style={{ paddingTop: 40, paddingBottom: 64 }}>
          {me &&
            me !== "out" &&
            (me.memberships.some((m) => m.slug === slug) ? (
              <>
                <h1>Welcome, {me.user.name.split(" ")[0] || "there"}</h1>
                <div className="pb-card pb-card--cream">
                  <h2>Your {org.labels.items?.toLowerCase() ?? "requests"} will show here</h2>
                  <p style={{ margin: 0 }}>
                    As {org.name} gets set up, you&apos;ll see your requests and their status, your
                    appointments, registrations, messages and receipts.
                  </p>
                </div>
              </>
            ) : (
              <div className="pb-alert pb-alert--info" role="status">
                This account isn&apos;t connected to {org.name}. If you think it should be, please
                contact them.
              </div>
            ))}
          <p style={{ marginTop: 24 }}>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              onClick={() => void signOut()}
            >
              Sign out
            </button>
          </p>
        </main>
      )}
    </BrandedPage>
  );
}
