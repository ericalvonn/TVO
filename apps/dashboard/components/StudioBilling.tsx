"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import {
  BILLING_KINDS,
  TERMS,
  annualText,
  dollars,
  planPrice,
  toCents,
  today,
  type Plan,
  type StudioBilling as Data,
  type Subscription,
} from "@/lib/money";
import { Alert, Checkbox, Field, Messages, Select, formatDay, formatMoney, useAction } from "./ui";
import { BillingInvoices } from "./BillingInvoices";
import { StudioProducts } from "./StudioProducts";

/** The price to fill in for a plan: none for a quote, which the studio sets. */
const startPrice = (p: Plan | undefined) =>
  p && !p.priceIsQuote ? dollars(p.monthlyPriceCents) : "";
const quoteHint = (p: Plan | undefined) =>
  p?.priceIsQuote
    ? `Custom quote${p.quoteFloorCents ? `, at least ${formatMoney(p.quoteFloorCents)} a month (studio only)` : ""}.`
    : undefined;

/** Proof & Batter's billing for one organization: plan, price, term, invoices. Studio admins only. */
export function StudioBilling({
  slug,
  data,
  reload,
}: {
  slug: string;
  data: Data;
  reload: () => Promise<void>;
}) {
  const sub = data.subscription && data.subscription.status !== "ended" ? data.subscription : null;
  const rate = data.plans.find((p) => p.code === sub?.planCode)?.overageCentsPerHour ?? null;
  return (
    <section className="pb-stack" aria-labelledby="billing-h" style={{ marginTop: 32 }}>
      <h2 id="billing-h">Billing</h2>
      {sub ? (
        <SubscriptionCard key={sub.id} slug={slug} sub={sub} data={data} reload={reload} />
      ) : (
        <StartForm slug={slug} data={data} reload={reload} />
      )}
      <BillingInvoices
        invoices={data.invoices}
        record={data.record}
        studio={{ slug, reload }}
        heading="Their invoices"
      />
      <div className="pb-grid">
        <ChargeForm slug={slug} rate={rate} reload={reload} />
        <RunBilling reload={reload} />
      </div>
      <StudioProducts slug={slug} data={data} reload={reload} />
    </section>
  );
}

function StartForm({
  slug,
  data,
  reload,
}: {
  slug: string;
  data: Data;
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const first = data.plans[0];
  const [f, setF] = useState({
    planCode: first?.code ?? "",
    term: "12_month" as Subscription["term"],
    billing: "monthly" as Subscription["billing"],
    startsOn: today(),
    listPrice: startPrice(first),
    foundingPrice: "",
    foundingUntil: "",
    couponCode: "",
    setupFee: "0",
    websiteValue: dollars(first?.websiteValueCents ?? 0),
    websitePaidUpfront: false,
    extraUsers: "0",
  });
  const plan = data.plans.find((x) => x.code === f.planCode);
  const termFor = (p: Plan | undefined, term: Subscription["term"]) =>
    p && !p.allowedTerms.includes(term) ? (p.allowedTerms[0] ?? term) : term;
  const withTerm = (x: typeof f, p: Plan | undefined, term: Subscription["term"]) => ({
    ...x,
    term,
    setupFee: term === "6_month" ? dollars(p?.setupFeeCents ?? 0) : "0",
    websitePaidUpfront: term === "month_to_month",
    websiteValue: term === "3_month_min" ? "0" : dollars(p?.websiteValueCents ?? 0),
    billing: term === "12_month" ? x.billing : ("monthly" as const),
  });
  const choosePlan = (code: string) => {
    const p = data.plans.find((x) => x.code === code);
    setF((x) =>
      withTerm({ ...x, planCode: code, listPrice: startPrice(p) }, p, termFor(p, x.term)),
    );
  };
  const chooseTerm = (term: Subscription["term"]) => setF((x) => withTerm(x, plan, term));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      await api(`/api/studio/orgs/${slug}/subscription`, {
        body: {
          planCode: f.planCode,
          term: f.term,
          billing: f.billing,
          startsOn: f.startsOn,
          ...(f.listPrice ? { listPriceCents: toCents(f.listPrice) ?? 0 } : {}),
          foundingPriceCents: f.foundingPrice ? toCents(f.foundingPrice) : null,
          foundingUntil: f.foundingPrice ? f.foundingUntil || null : null,
          couponCode: f.couponCode || null,
          setupFeeCents: toCents(f.setupFee) ?? 0,
          websiteValueCents: toCents(f.websiteValue) ?? 0,
          websitePaidUpfront: f.websitePaidUpfront,
          extraUsers: Number(f.extraUsers || 0),
        },
      });
      await reload();
    }, "Subscription started. Modules switched to match the plan.");
  };
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="start-h">
      <h3 id="start-h" style={{ margin: 0 }}>
        Start a subscription
      </h3>
      <p className="pb-muted" style={{ margin: 0 }}>
        The plan switches their modules. The first invoice goes out on the start date.
      </p>
      <div className="pb-grid">
        <Select label="Plan" value={f.planCode} onChange={(e) => choosePlan(e.target.value)}>
          {data.plans.map((p) => (
            <option key={p.code} value={p.code}>
              {p.name} ({planPrice(p)})
            </option>
          ))}
        </Select>
        <Select
          label="Term"
          value={f.term}
          hint={
            plan?.allowedTerms.length === 1
              ? `${plan.name} is a 12-month agreement only.`
              : undefined
          }
          onChange={(e) => chooseTerm(e.target.value as Subscription["term"])}
        >
          {Object.entries(TERMS)
            .filter(([k]) => !plan || plan.allowedTerms.includes(k as Subscription["term"]))
            .map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
        </Select>
        <Select
          label="Billing"
          value={f.billing}
          hint={`Annual: ${plan?.annualDiscountPercent ?? 10}% off 12 months, paid upfront (12-month term only).`}
          onChange={(e) => setF({ ...f, billing: e.target.value as Subscription["billing"] })}
        >
          <option value="monthly">Monthly</option>
          <option value="annual" disabled={f.term !== "12_month"}>
            Annual
          </option>
        </Select>
      </div>
      <div className="pb-grid">
        <Field
          label="Starts"
          type="date"
          value={f.startsOn}
          onChange={(e) => setF({ ...f, startsOn: e.target.value })}
        />
        <Field
          label="Monthly price ($)"
          inputMode="decimal"
          hint={quoteHint(plan)}
          value={f.listPrice}
          onChange={(e) => setF({ ...f, listPrice: e.target.value })}
        />
        <Select
          label="Coupon"
          value={f.couponCode}
          onChange={(e) => setF({ ...f, couponCode: e.target.value })}
        >
          <option value="">None</option>
          {data.coupons.map((c) => (
            <option key={c.code} value={c.code}>
              {c.name} ({c.percentOff}% off)
            </option>
          ))}
        </Select>
      </div>
      <div className="pb-grid">
        <Field
          label="Founding rate ($ a month, optional)"
          inputMode="decimal"
          hint="A locked price with an end date."
          value={f.foundingPrice}
          onChange={(e) => setF({ ...f, foundingPrice: e.target.value })}
        />
        <Field
          label="Founding rate ends"
          type="date"
          value={f.foundingUntil}
          onChange={(e) => setF({ ...f, foundingUntil: e.target.value })}
        />
        <Field
          label="Extra users (beyond 5, $10 each a month)"
          inputMode="numeric"
          value={f.extraUsers}
          onChange={(e) => setF({ ...f, extraUsers: e.target.value.replace(/\D/g, "") })}
        />
      </div>
      <div className="pb-grid">
        <Field
          label="Setup fee ($)"
          inputMode="decimal"
          value={f.setupFee}
          onChange={(e) => setF({ ...f, setupFee: e.target.value })}
        />
        <Field
          label="Included website value ($)"
          inputMode="decimal"
          hint="$1,500 for 3 pages, $3,000 for 5, $6,000 for 10. Sets the early-cancellation balance."
          value={f.websiteValue}
          onChange={(e) => setF({ ...f, websiteValue: e.target.value })}
        />
      </div>
      <Checkbox
        label="The website was paid upfront"
        checked={f.websitePaidUpfront}
        onChange={(e) => setF({ ...f, websitePaidUpfront: e.target.checked })}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
          Start the subscription
        </button>
      </div>
    </form>
  );
}

function SubscriptionCard({
  slug,
  sub,
  data,
  reload,
}: {
  slug: string;
  sub: Subscription;
  data: Data;
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const cancel = useAction();
  const fromSub = () => ({
    planCode: sub.planCode,
    listPrice: dollars(sub.listPriceCents),
    couponCode: sub.couponCode ?? "",
    foundingPrice: sub.foundingPriceCents === null ? "" : dollars(sub.foundingPriceCents),
    foundingUntil: sub.foundingUntil ?? "",
    extraUsers: String(sub.extraUsers),
  });
  const [f, setF] = useState(fromSub);
  // After a save the saved values come back; keep the form (and its message) in step.
  const saved = [
    sub.planCode,
    sub.listPriceCents,
    sub.couponCode,
    sub.extraUsers,
    sub.foundingPriceCents,
    sub.foundingUntil,
  ].join("|");
  useEffect(() => setF(fromSub()), [saved]);
  const [c, setC] = useState({ effectiveOn: today(), reason: "" });
  const save = (e: FormEvent) => {
    e.preventDefault();
    void act.run(
      async () => {
        await api(`/api/studio/orgs/${slug}/subscription`, {
          method: "PATCH",
          body: {
            planCode: f.planCode,
            listPriceCents: toCents(f.listPrice) ?? 0,
            couponCode: f.couponCode || null,
            foundingPriceCents: f.foundingPrice ? toCents(f.foundingPrice) : null,
            foundingUntil: f.foundingPrice ? f.foundingUntil || null : null,
            extraUsers: Number(f.extraUsers || 0),
          },
        });
        await reload();
      },
      f.planCode !== sub.planCode ? "Plan changed. Their modules switched to match." : "Saved.",
    );
  };
  const doCancel = (e: FormEvent) => {
    e.preventDefault();
    if (
      !window.confirm(
        `Cancel ${sub.planName} effective ${formatDay(c.effectiveOn)}? An early-cancellation balance of about ${formatMoney(sub.balanceIfCancelledCents)} will be invoiced.`,
      )
    )
      return;
    void cancel.run(async () => {
      const r = await api<{ balanceCents: number }>(
        `/api/studio/orgs/${slug}/subscription/cancel`,
        {
          body: c,
        },
      );
      await reload();
      return r.balanceCents
        ? `Cancelled. A balance of ${formatMoney(r.balanceCents)} was invoiced.`
        : "Cancelled. No balance is owed.";
    });
  };
  const p = sub.price;
  return (
    <div className="pb-grid">
      <div className="pb-card pb-stack">
        <h3 style={{ margin: 0 }}>
          {sub.planName}{" "}
          <span
            className={
              sub.status === "active" ? "pb-badge pb-badge--shared" : "pb-badge pb-badge--warn"
            }
          >
            {sub.status === "active"
              ? "Active"
              : `Ends ${sub.cancelEffectiveOn ? formatDay(sub.cancelEffectiveOn) : "soon"}`}
          </span>
        </h3>
        <dl className="pb-facts" style={{ margin: 0 }}>
          <dt>Term</dt>
          <dd>
            {TERMS[sub.term]}
            {sub.termEndsOn && `, through ${formatDay(sub.termEndsOn)}`}
          </dd>
          <dt>Billing</dt>
          <dd>{annualText(sub)}</dd>
          {p && (
            <>
              <dt>Today&apos;s price</dt>
              <dd>
                {formatMoney(p.monthlyCents)} a month
                {p.founding && " (founding rate)"}
                {p.couponPercent > 0 && `, ${p.couponPercent}% off`}
                {p.extraUsersCents > 0 &&
                  `, includes ${formatMoney(p.extraUsersCents)} for extra users`}
              </dd>
            </>
          )}
          {sub.foundingUntil && (
            <>
              <dt>Founding rate</dt>
              <dd>
                {formatMoney(sub.foundingPriceCents ?? 0)} until {formatDay(sub.foundingUntil)}
              </dd>
            </>
          )}
          <dt>Started</dt>
          <dd>{formatDay(sub.startsOn)}</dd>
          <dt>If cancelled today</dt>
          <dd>{formatMoney(sub.balanceIfCancelledCents)} early-cancellation balance</dd>
        </dl>
      </div>
      {sub.status === "active" && (
        <form className="pb-card pb-stack" onSubmit={save} noValidate aria-labelledby="change-h">
          <h3 id="change-h" style={{ margin: 0 }}>
            Change the plan or price
          </h3>
          <Select
            label="Plan"
            hint="Their modules switch to match as soon as you save."
            value={f.planCode}
            onChange={(e) => {
              const pl = data.plans.find((x) => x.code === e.target.value);
              setF({
                ...f,
                planCode: e.target.value,
                listPrice: pl ? startPrice(pl) : f.listPrice,
              });
            }}
          >
            {data.plans
              .filter((pl) => pl.code === sub.planCode || pl.allowedTerms.includes(sub.term))
              .map((pl) => (
                <option key={pl.code} value={pl.code}>
                  {pl.name} ({planPrice(pl)})
                </option>
              ))}
          </Select>
          <div className="pb-grid">
            <Field
              label="Monthly price ($)"
              inputMode="decimal"
              hint={quoteHint(data.plans.find((x) => x.code === f.planCode))}
              value={f.listPrice}
              onChange={(e) => setF({ ...f, listPrice: e.target.value })}
            />
            <Field
              label="Extra users"
              inputMode="numeric"
              value={f.extraUsers}
              onChange={(e) => setF({ ...f, extraUsers: e.target.value.replace(/\D/g, "") })}
            />
          </div>
          <Select
            label="Coupon"
            value={f.couponCode}
            onChange={(e) => setF({ ...f, couponCode: e.target.value })}
          >
            <option value="">None</option>
            {sub.couponCode && !data.coupons.some((cp) => cp.code === sub.couponCode) && (
              <option value={sub.couponCode}>
                {sub.couponCode} (retired, kept on this subscription)
              </option>
            )}
            {data.coupons.map((cp) => (
              <option key={cp.code} value={cp.code}>
                {cp.name} ({cp.percentOff}% off)
              </option>
            ))}
          </Select>
          <div className="pb-grid">
            <Field
              label="Founding rate ($)"
              inputMode="decimal"
              value={f.foundingPrice}
              onChange={(e) => setF({ ...f, foundingPrice: e.target.value })}
            />
            <Field
              label="Founding rate ends"
              type="date"
              value={f.foundingUntil}
              onChange={(e) => setF({ ...f, foundingUntil: e.target.value })}
            />
          </div>
          <Messages error={act.error} done={act.done} />
          <div>
            <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
              Save the plan and price
            </button>
          </div>
        </form>
      )}
      {sub.status === "active" && (
        <form
          className="pb-card pb-stack"
          onSubmit={doCancel}
          noValidate
          aria-labelledby="cancel-h"
        >
          <h3 id="cancel-h" style={{ margin: 0 }}>
            Cancel the subscription
          </h3>
          <p className="pb-muted" style={{ margin: 0 }}>
            The early-cancellation balance is the unpaid share of the included website, spread
            evenly over the term.
          </p>
          <Field
            label="Last day"
            type="date"
            value={c.effectiveOn}
            onChange={(e) => setC({ ...c, effectiveOn: e.target.value })}
          />
          <Field
            label="Reason"
            value={c.reason}
            onChange={(e) => setC({ ...c, reason: e.target.value })}
          />
          <Messages error={cancel.error} done={cancel.done} />
          <div>
            <button type="submit" className="pb-button pb-button--danger" disabled={cancel.busy}>
              Cancel the subscription
            </button>
          </div>
        </form>
      )}
      {sub.status === "cancelled" && (
        <Alert kind="info">
          Cancelled{sub.cancelReason ? `: ${sub.cancelReason}` : ""}. Their plan ends{" "}
          {sub.cancelEffectiveOn ? formatDay(sub.cancelEffectiveOn) : "soon"}
          {sub.cancellationBalanceCents
            ? `, with a ${formatMoney(sub.cancellationBalanceCents)} balance invoiced`
            : ""}
          .
        </Alert>
      )}
    </div>
  );
}

function ChargeForm({
  slug,
  rate,
  reload,
}: {
  slug: string;
  /** Their plan's overage rate, in cents an hour. */
  rate: number | null;
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const [f, setF] = useState({
    kind: (rate === null ? "other" : "overage") as "overage" | "setup" | "other",
    description: rate === null ? "" : "Extra studio time",
    hours: "1",
    amount: "",
    dueOn: today(),
    approved: false,
  });
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const line =
        f.kind === "overage"
          ? { description: f.description, quantity: Number(f.hours || 0), unitCents: rate ?? 0 }
          : { description: f.description, quantity: 1, unitCents: toCents(f.amount) ?? 0 };
      await api(`/api/studio/orgs/${slug}/billing-invoices`, {
        body: { kind: f.kind, dueOn: f.dueOn, lines: [line], approvedInWriting: f.approved },
      });
      await reload();
    }, "Invoice created. Their owner is emailed.");
  };
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="charge-h">
      <h3 id="charge-h" style={{ margin: 0 }}>
        Add a charge
      </h3>
      <Select
        label="What for"
        value={f.kind}
        onChange={(e) => {
          const kind = e.target.value as typeof f.kind;
          setF({
            ...f,
            kind,
            description: kind === "overage" ? "Extra studio time" : BILLING_KINDS[kind],
          });
        }}
      >
        {rate !== null && (
          <option value="overage">Extra studio time ({formatMoney(rate)} an hour)</option>
        )}
        <option value="setup">Setup fee</option>
        <option value="other">Something else</option>
      </Select>
      <Field
        label="Description"
        value={f.description}
        onChange={(e) => setF({ ...f, description: e.target.value })}
      />
      {f.kind === "overage" ? (
        <Field
          label="Hours"
          inputMode="numeric"
          value={f.hours}
          onChange={(e) => setF({ ...f, hours: e.target.value.replace(/\D/g, "") })}
        />
      ) : (
        <Field
          label="Amount ($)"
          inputMode="decimal"
          value={f.amount}
          onChange={(e) => setF({ ...f, amount: e.target.value })}
        />
      )}
      <Field
        label="Due"
        type="date"
        value={f.dueOn}
        onChange={(e) => setF({ ...f, dueOn: e.target.value })}
      />
      {f.kind === "overage" && (
        <Checkbox
          label="They approved this time in writing"
          hint="Extra time is billed only with written approval."
          checked={f.approved}
          onChange={(e) => setF({ ...f, approved: e.target.checked })}
        />
      )}
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy}>
          Create the invoice
        </button>
      </div>
    </form>
  );
}

function RunBilling({ reload }: { reload: () => Promise<void> }) {
  const act = useAction();
  return (
    <div className="pb-card pb-stack">
      <h3 style={{ margin: 0 }}>Billing run</h3>
      <p className="pb-muted" style={{ margin: 0 }}>
        Runs every day on its own: issues invoices that are due and ends cancelled plans. Run it now
        to catch up after a change. It never bills twice.
      </p>
      <Messages error={act.error} done={act.done} />
      <div>
        <button
          type="button"
          className="pb-button pb-button--quiet"
          disabled={act.busy}
          onClick={() =>
            void act.run(async () => {
              const r = await api<{ issued: number; ended: number }>("/api/studio/billing/run", {
                body: {},
              });
              await reload();
              return `Done. ${r.issued} ${r.issued === 1 ? "invoice" : "invoices"} issued, ${r.ended} ${r.ended === 1 ? "plan" : "plans"} ended.`;
            })
          }
        >
          Run billing now
        </button>
      </div>
    </div>
  );
}
