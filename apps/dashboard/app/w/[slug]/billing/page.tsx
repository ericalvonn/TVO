"use client";

import Link from "next/link";
import { use, useEffect, useState } from "react";
import { BillingInvoices } from "@/components/BillingInvoices";
import { HoursSummary } from "@/components/StudioProducts";
import { WorkspacePage, useWs } from "@/components/Workspace";
import { Alert, formatDay, formatMoney, useAction, useApi } from "@/components/ui";
import { api } from "@/lib/api";
import { PRODUCT_STATUS, TERMS, annualText, type Billing, type OrgProduct } from "@/lib/money";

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
                <dd>{annualText(sub)}</dd>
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
          <Products
            slug={ws.slug}
            products={b.products}
            hours={b.hours}
            canAnswer={ws.role === "owner"}
            reload={r.reload}
          />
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

/** Assistants, hours and extras: what the studio proposed and what they have. */
function Products({
  slug,
  products,
  hours,
  canAnswer,
  reload,
}: {
  slug: string;
  products: OrgProduct[];
  hours: Billing["hours"];
  canAnswer: boolean;
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const waiting = products.filter((p) => p.status === "proposed");
  const current = products.filter((p) => p.status === "active" || p.status === "approved");
  if (!waiting.length && !current.length && !hours.length) return null;
  const price = (p: OrgProduct) =>
    `${formatMoney(p.priceCents * p.quantity)}${p.billing === "monthly" ? " a month" : ""}${
      p.setupCents > 0 ? `, plus ${formatMoney(p.setupCents)} to set up` : ""
    }`;
  const what = (p: OrgProduct) =>
    `${p.name}${p.kind === "hour_block" && p.hours ? `, ${p.hours} hours` : ""}${
      p.quantity > 1 ? ` × ${p.quantity}` : ""
    }${p.source === "upgrade" ? " (upgrade)" : ""}`;
  const answer = (p: OrgProduct, approve: boolean) => {
    if (approve && !window.confirm(`Approve ${what(p)} for ${price(p)}?`)) return;
    void act.run(async () => {
      const res = await api<{ status: string; invoiceId: string | null }>(
        `/api/orgs/${slug}/billing/products/${p.id}/answer`,
        { body: { approve } },
      );
      await reload();
      if (!approve) return "Declined. Nothing was charged.";
      return res.status === "approved"
        ? "Approved. Its invoice is below; it starts once paid."
        : "Approved. It's on from today.";
    });
  };
  return (
    <section className="pb-card pb-stack" aria-labelledby="extras-h">
      <h2 id="extras-h" style={{ margin: 0 }}>
        Assistants, hours and extras
      </h2>
      {waiting.length > 0 && (
        <div className="pb-stack">
          <h3 style={{ margin: 0 }}>Waiting for your approval</h3>
          <ul className="pb-list">
            {waiting.map((p) => (
              <li key={p.id}>
                <strong>{what(p)}</strong>: {price(p)}
                {p.note && <span className="pb-muted">. {p.note}</span>}
                {canAnswer && (
                  <span style={{ display: "flex", flexWrap: "wrap", gap: 8, marginTop: 8 }}>
                    <button
                      type="button"
                      className="pb-button pb-button--accent"
                      disabled={act.busy}
                      onClick={() => answer(p, true)}
                    >
                      Approve
                    </button>
                    <button
                      type="button"
                      className="pb-button pb-button--quiet"
                      disabled={act.busy}
                      onClick={() => answer(p, false)}
                    >
                      Decline
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
          {!canAnswer && (
            <p className="pb-muted" style={{ margin: 0 }}>
              Your organization&apos;s owner approves these.
            </p>
          )}
        </div>
      )}
      {act.error && <Alert kind="error">{act.error}</Alert>}
      {act.done && <Alert kind="success">{act.done}</Alert>}
      {current.length > 0 && (
        <ul className="pb-list" aria-label="What you have">
          {current.map((p) => (
            <li key={p.id}>
              <strong>{what(p)}</strong>: {price(p)}. {PRODUCT_STATUS[p.status]}
              {p.startsOn && p.status === "active" ? ` since ${formatDay(p.startsOn)}` : ""}.
            </li>
          ))}
        </ul>
      )}
      <HoursSummary data={{ hours }} />
      <p className="pb-muted" style={{ margin: 0 }}>
        Human assistant hours and extra digital usage are prepaid. Nothing is unlimited, and nothing
        extra is charged without your approval.
      </p>
    </section>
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
