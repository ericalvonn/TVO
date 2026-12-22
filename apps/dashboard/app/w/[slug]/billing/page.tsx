"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { BillingInvoices } from "@/components/BillingInvoices";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, formatDay, formatMoney, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import { TERMS, type Billing } from "@/lib/money";

function BillingPage() {
  const ws = useWs();
  const r = useApi<Billing>(`/api/orgs/${ws.slug}/billing`);
  const act = useAction();
  const [paid, setPaid] = useState(false);
  useEffect(() => {
    setPaid(new URLSearchParams(window.location.search).has("paid"));
  }, []);
  const b = r.data;
  const sub = b?.subscription && b.subscription.status !== "ended" ? b.subscription : null;
  return (
    <div className="pb-stack">
      <h1>Billing</h1>
      <p className="pb-muted" style={{ margin: 0, maxWidth: 680 }}>
        Your Proof &amp; Batter plan and invoices. Payments go through a secure payment page; we
        never see or keep your card number.
      </p>
      {paid && (
        <Alert kind="success">
          Thank you. Your payment shows here once the payment processor confirms it, usually within
          a minute.
        </Alert>
      )}
      {r.error && <Alert kind="error">{r.error.message}</Alert>}
      {b && (
        <>
          {sub ? (
            <section className="pb-card pb-stack" aria-labelledby="plan-h">
              <h2 id="plan-h" style={{ margin: 0 }}>
                {sub.planName} plan
              </h2>
              <dl className="pb-facts" style={{ margin: 0 }}>
                <dt>Price</dt>
                <dd>
                  {sub.price
                    ? formatMoney(sub.price.monthlyCents)
                    : formatMoney(sub.listPriceCents)}{" "}
                  a month
                  {sub.price?.founding && sub.foundingUntil
                    ? ` (founding rate until ${formatDay(sub.foundingUntil)})`
                    : ""}
                  {sub.price && sub.price.couponPercent > 0
                    ? `, includes ${sub.price.couponPercent}% off`
                    : ""}
                </dd>
                <dt>Billed</dt>
                <dd>{sub.billing === "annual" ? "Once a year (10 months for 12)" : "Monthly"}</dd>
                <dt>Term</dt>
                <dd>
                  {TERMS[sub.term]}
                  {sub.termEndsOn && `, through ${formatDay(sub.termEndsOn)}`}
                </dd>
                {sub.status === "cancelled" && sub.cancelEffectiveOn && (
                  <>
                    <dt>Ends</dt>
                    <dd>{formatDay(sub.cancelEffectiveOn)}</dd>
                  </>
                )}
              </dl>
              <p className="pb-muted" style={{ margin: 0 }}>
                To change your plan, ask the studio. Your features switch as soon as the plan
                changes.
              </p>
            </section>
          ) : (
            <Alert kind="info">You don&apos;t have a plan on file yet.</Alert>
          )}
          {act.error && <Alert kind="error">{act.error}</Alert>}
          <BillingInvoices
            heading="Invoices"
            level={2}
            invoices={b.invoices}
            record={b.record}
            onPay={(i) =>
              void act.run(async () => {
                const { url } = await api<{ url: string }>(
                  `/api/orgs/${ws.slug}/billing/invoices/${i.id}/pay`,
                  { body: {} },
                );
                window.location.assign(url);
              })
            }
          />
          <p>
            <Link href={`${ws.base}/money`}>Taking payments from your own customers or donors</Link>
          </p>
        </>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <BillingPage />
    </WorkspacePage>
  );
}
