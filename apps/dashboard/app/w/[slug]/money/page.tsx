"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, Messages, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import type { MoneyStatus } from "@/lib/money";

/** The organization's own payment account: where its customers' and donors' money goes. */
function MoneyPage() {
  const ws = useWs();
  const r = useApi<MoneyStatus>(`/api/orgs/${ws.slug}/money`);
  const act = useAction();
  const [back, setBack] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setBack(q.has("connected") ? "connected" : q.has("connect") ? "again" : null);
  }, []);
  // Coming back from the processor: ask where the account stands now.
  useEffect(() => {
    if (back !== "connected" || !r.data?.account || r.data.account.status !== "pending") return;
    if (!r.data.canConnect) return;
    void api(`/api/orgs/${ws.slug}/payments-account/refresh`, { body: {} }).then(
      () => r.reload(),
      () => undefined,
    );
  }, [back, r.data?.account?.status]);
  const m = r.data;
  const a = m?.account && m.account.status !== "disconnected" ? m.account : null;
  const connect = () =>
    void act.run(async () => {
      const { url } = await api<{ url: string }>(`/api/orgs/${ws.slug}/payments-account/connect`, {
        body: {},
      });
      window.location.assign(url);
    });
  return (
    <div className="pb-stack" style={{ maxWidth: 720 }}>
      <h1>Payments</h1>
      <p className="pb-muted" style={{ margin: 0 }}>
        Invoices and gifts are paid into your own payment account. The money goes straight to you;
        Proof &amp; Batter never holds it, and nobody here sees card or bank numbers.
      </p>
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {back === "again" && (
        <Alert kind="info">The setup link expired. Pick up where you left off below.</Alert>
      )}
      {m && (
        <section className="pb-card pb-stack" aria-labelledby="acct-h">
          <h2 id="acct-h" style={{ margin: 0 }}>
            {a?.status === "active" && a.chargesEnabled
              ? "Your payment account is ready"
              : a
                ? "Finish setting up your payment account"
                : "Set up a payment account"}
          </h2>
          {a?.status === "active" && a.chargesEnabled ? (
            <p style={{ margin: 0 }}>
              Customers can pay invoices
              {m.donations ? " and donors can give" : ""} online. Payouts and refunds are handled in
              your payment processor&apos;s dashboard.
            </p>
          ) : a ? (
            <p style={{ margin: 0 }}>
              The processor still needs a few details before you can take payments. It asks for them
              directly; we never see them.
            </p>
          ) : (
            <p style={{ margin: 0 }}>
              You&apos;ll set up an account with our payment processor. It asks for your business
              details and where to send payouts.
            </p>
          )}
          <Messages error={act.error} done={act.done} />
          {m.canConnect ? (
            <div className="pb-row">
              {!(a?.status === "active" && a.chargesEnabled) && (
                <button
                  type="button"
                  className="pb-button pb-button--accent"
                  disabled={act.busy}
                  onClick={connect}
                >
                  {a ? "Finish setting up payments" : "Set up payments"}
                </button>
              )}
              {a && (
                <button
                  type="button"
                  className="pb-button pb-button--quiet"
                  disabled={act.busy}
                  onClick={() =>
                    window.confirm(
                      "Stop taking payments here? Customers and donors won't be able to start new payments. You can set it up again later.",
                    ) &&
                    void act.run(async () => {
                      await api(`/api/orgs/${ws.slug}/payments-account/disconnect`, { body: {} });
                      await r.reload();
                    }, "Payments are switched off.")
                  }
                >
                  Stop taking payments
                </button>
              )}
            </div>
          ) : ws.me.user.isStudioAdmin ? (
            <p style={{ margin: 0 }}>
              You need support access to set this up or change it. It closes after 60 minutes.{" "}
              <Link href={`/studio/orgs/${ws.slug}`}>Open support access</Link>, then come back
              here.
            </p>
          ) : (
            <p className="pb-muted" style={{ margin: 0 }}>
              Only an owner can set this up or change it.
            </p>
          )}
        </section>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <MoneyPage />
    </WorkspacePage>
  );
}
