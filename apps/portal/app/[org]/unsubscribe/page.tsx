"use client";

import { use, useEffect, useState } from "react";
import { PortalError, call } from "@/lib/portal";
import { PublicPage, tokenFromHash } from "@/lib/public";

interface Info {
  orgName: string;
  email: string;
  unsubscribed: boolean;
}

function Unsubscribe() {
  const [token, setToken] = useState<string | null | undefined>(undefined);
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const t = tokenFromHash("t");
    setToken(t);
    if (!t) return;
    call<Info>("/api/public/email/unsubscribe/info", { token: t }).then(setInfo, (e) =>
      setError(
        e instanceof PortalError && e.status === 404
          ? "This link isn't valid. Use the unsubscribe link at the bottom of the email."
          : "We couldn't load this page. Please try again.",
      ),
    );
  }, []);

  if (token === undefined) return <p role="status">Loading…</p>;
  if (!token)
    return (
      <div className="pb-alert pb-alert--info" role="status">
        Use the unsubscribe link at the bottom of any email from us.
      </div>
    );
  return (
    <div className="pb-stack">
      <h1>Email preferences</h1>
      {error && (
        <div className="pb-alert pb-alert--error" role="alert">
          {error}
        </div>
      )}
      {info && info.unsubscribed && (
        <div className="pb-alert pb-alert--success" role="status">
          You&apos;re unsubscribed. {info.orgName} won&apos;t send news or offers to {info.email}.
          You may still get messages about things you booked or asked for.
        </div>
      )}
      {info && !info.unsubscribed && (
        <div className="pb-card pb-stack">
          <p style={{ margin: 0 }}>
            Stop news and offers from {info.orgName} to <strong>{info.email}</strong>?
          </p>
          <div>
            <button
              type="button"
              className="pb-button pb-button--accent"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                setError(null);
                call<Info>("/api/public/email/unsubscribe", { token })
                  .then(setInfo, () => setError("That didn't work. Please try again."))
                  .finally(() => setBusy(false));
              }}
            >
              Unsubscribe me
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ org: string }> }) {
  const { org } = use(params);
  return <PublicPage slug={org}>{() => <Unsubscribe />}</PublicPage>;
}
