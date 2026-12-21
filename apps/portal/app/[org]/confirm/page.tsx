"use client";

import { use, useEffect, useState } from "react";
import { PortalError, call } from "@/lib/portal";
import { PublicPage, tokenFromHash } from "@/lib/public";

function Confirm({ orgName }: { orgName: string }) {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => setToken(tokenFromHash()), []);

  if (token === undefined) return <p role="status">Loading…</p>;
  if (!token)
    return (
      <div className="pb-alert pb-alert--info" role="status">
        Open the link in the email we sent you to confirm your subscription.
      </div>
    );
  return (
    <div className="pb-stack">
      <h1>Join the {orgName} email list</h1>
      {error && (
        <div className="pb-alert pb-alert--error" role="alert">
          {error}
        </div>
      )}
      {done ? (
        <div className="pb-alert pb-alert--success" role="status">
          You&apos;re subscribed. Every email has a link to unsubscribe whenever you like.
        </div>
      ) : (
        <div className="pb-card pb-stack">
          <p style={{ margin: 0 }}>
            Confirm that you&apos;d like news and offers from {orgName} by email.
          </p>
          <div>
            <button
              type="button"
              className="pb-button pb-button--accent"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                call("/api/public/newsletter/confirm", { token })
                  .then(
                    () => setDone(true),
                    (e) =>
                      setError(
                        e instanceof PortalError && e.status === 409
                          ? "This link has expired. Sign up again on the website and we'll send a fresh one."
                          : e instanceof PortalError && e.status === 404
                            ? "This link isn't valid. Open the most recent email we sent you."
                            : "That didn't work. Please try again.",
                      ),
                  )
                  .finally(() => setBusy(false));
              }}
            >
              Confirm my subscription
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org } = use(params);
  return <PublicPage slug={org}>{(o) => <Confirm orgName={o.name} />}</PublicPage>;
}
