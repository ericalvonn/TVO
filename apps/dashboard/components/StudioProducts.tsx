"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import {
  ALLOWANCES,
  PRODUCT_KINDS,
  PRODUCT_STATUS,
  dollars,
  toCents,
  today,
  type CatalogProduct,
  type OrgProduct,
  type StudioBilling as Data,
} from "@/lib/money";
import { Field, Messages, Select, formatDay, formatMoney, useAction } from "./ui";

const hours = (m: number) => `${Math.round((m / 60) * 10) / 10} h`;

/** How a catalog product is priced, in a line. */
export function catalogPrice(p: CatalogProduct): string {
  if (p.priceIsQuote) return "custom quote";
  if (p.kind === "hour_block")
    return `${formatMoney(p.hourlyRateCents ?? 0)}/h, blocks of ${p.blockHours.join(", ")} hours`;
  if (p.kind === "tool_addon")
    return `from ${formatMoney(p.setupMinCents ?? 0)} setup, then from ${formatMoney(p.priceMinCents ?? 0)}/mo`;
  const per = p.billing === "monthly" ? "/mo" : "";
  if (p.priceCents !== null) return `${formatMoney(p.priceCents)}${per}`;
  if (p.priceMaxCents !== null)
    return `${formatMoney(p.priceMinCents ?? 0)} to ${formatMoney(p.priceMaxCents)}${per}`;
  return `from ${formatMoney(p.priceMinCents ?? 0)}${per}`;
}

/** Assistants, hours, retainers, extras and add-ons for one organization. Studio admins only. */
export function StudioProducts({
  slug,
  data,
  reload,
}: {
  slug: string;
  data: Data;
  reload: () => Promise<void>;
}) {
  const planCode = data.subscription?.status !== "ended" ? data.subscription?.planCode : undefined;
  const plan = data.plans.find((p) => p.code === planCode);
  const timed = data.products.filter(
    (p) => p.status === "active" && (p.kind === "hour_block" || p.kind === "retainer"),
  );
  const codes = [...new Set(timed.map((p) => p.productCode))];
  return (
    <section className="pb-stack" aria-labelledby="products-h" style={{ marginTop: 32 }}>
      <h2 id="products-h">Assistants, hours and extras</h2>
      {plan && plan.includes.length > 0 && (
        <p className="pb-muted" style={{ margin: 0 }}>
          {plan.name} includes{" "}
          {plan.includes
            .map((i) => {
              const name =
                data.catalog.find((c) => c.code === i.productCode)?.name ?? i.productCode;
              return i.rule === "included"
                ? name
                : `an upgrade to ${name} for ${formatMoney(i.priceCents)} more a month`;
            })
            .join(", and ")}
          . Human assistant hours are separate.
        </p>
      )}
      <HoursSummary data={data} />
      <ProductList slug={slug} products={data.products} reload={reload} />
      <div className="pb-grid">
        <ProposeForm slug={slug} data={data} reload={reload} />
        {codes.length > 0 && <LogTime slug={slug} data={data} codes={codes} reload={reload} />}
      </div>
    </section>
  );
}

export function HoursSummary({ data }: { data: Pick<Data, "hours"> }) {
  if (!data.hours.length) return null;
  return (
    <ul className="pb-list" aria-label="Hours used">
      {data.hours.map((h) =>
        h.kind === "block" ? (
          <li key={`b-${h.productCode}`}>
            <strong>{h.name}</strong>: {hours(h.usedMinutes)} used of {hours(h.purchasedMinutes)}{" "}
            prepaid, {hours(Math.max(h.purchasedMinutes - h.usedMinutes, 0))} left. Prepaid hours
            don&apos;t expire.
          </li>
        ) : (
          <li key={`r-${h.id}`}>
            <strong>{h.name}</strong>
            {h.includedMinutes === null
              ? `: ${hours(h.usedMinutes)} this month`
              : `: ${hours(h.usedMinutes)} of ${hours(h.includedMinutes)} this month (since ${formatDay(h.periodStart)})`}
            {h.overageMinutes > 0 && `, plus ${hours(h.overageMinutes)} approved extra`}. Unused
            hours don&apos;t roll over.
          </li>
        ),
      )}
    </ul>
  );
}

function ProductList({
  slug,
  products,
  reload,
}: {
  slug: string;
  products: OrgProduct[];
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const shown = products.filter((p) => p.status !== "declined" && p.status !== "ended");
  if (!shown.length)
    return (
      <p className="pb-muted" style={{ margin: 0 }}>
        Nothing besides the plan yet.
      </p>
    );
  const end = (p: OrgProduct) => {
    const what = p.status === "proposed" ? "Withdraw" : "End";
    if (!window.confirm(`${what} ${p.name}?`)) return;
    void act.run(
      async () => {
        await api(`/api/studio/orgs/${slug}/products/${p.id}/end`, {
          body: {
            endsOn: today(),
            reason: p.status === "proposed" ? "Withdrawn" : "Ended by the studio",
          },
        });
        await reload();
      },
      `${p.name}: ${p.status === "proposed" ? "withdrawn" : "ended"}.`,
    );
  };
  return (
    <div className="pb-stack">
      <table className="pb-table pb-table--stack">
        <caption className="pb-sr">What they have besides the plan</caption>
        <thead>
          <tr>
            <th scope="col">What</th>
            <th scope="col">Price</th>
            <th scope="col">Status</th>
            <th scope="col">
              <span className="pb-sr">Actions</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {shown.map((p) => (
            <tr key={p.id}>
              <td data-label="What">
                {p.name}
                {p.hours !== null && p.kind === "hour_block" && `, ${p.hours} hours`}
                {p.quantity > 1 && ` × ${p.quantity}`}
                {p.source === "upgrade" && " (plan upgrade)"}
                {p.source === "included_custom" && " (included, custom allowances)"}
              </td>
              <td data-label="Price">
                {formatMoney(p.priceCents * p.quantity)}
                {p.billing === "monthly" && "/mo"}
                {p.setupCents > 0 && `, ${formatMoney(p.setupCents)} setup`}
              </td>
              <td data-label="Status">
                {PRODUCT_STATUS[p.status]}
                {p.approvalKind === "written" && " (written approval)"}
              </td>
              <td>
                {(p.status === "proposed" ||
                  (p.status === "active" && p.billing === "monthly")) && (
                  <button
                    type="button"
                    className="pb-button pb-button--quiet"
                    onClick={() => end(p)}
                  >
                    {p.status === "proposed" ? "Withdraw" : "End"}
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <Messages error={act.error} done={act.done} />
    </div>
  );
}

function ProposeForm({
  slug,
  data,
  reload,
}: {
  slug: string;
  data: Data;
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const [f, setF] = useState({
    productCode: data.catalog[0]?.code ?? "",
    hours: "",
    quantity: "1",
    price: "",
    setup: "",
    note: "",
    written: "",
    allowances: {} as Record<string, string>,
  });
  const p = data.catalog.find((c) => c.code === f.productCode);
  const planCode = data.subscription?.status !== "ended" ? data.subscription?.planCode : undefined;
  const rule = data.plans
    .find((x) => x.code === planCode)
    ?.includes.find((i) => i.productCode === f.productCode);
  const boughtBlock = data.products.some(
    (x) => x.productCode === f.productCode && (x.status === "active" || x.status === "ended"),
  );
  const needsPrice =
    p && (p.kind === "tool_addon" || (p.kind === "creative_extra" && p.priceCents === null));
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!p) return;
    const allowances = Object.fromEntries(
      Object.entries(f.allowances)
        .filter(([, v]) => v !== "")
        .map(([k, v]) => [k, Number(v)]),
    );
    void act.run(
      async () => {
        await api(`/api/studio/orgs/${slug}/products`, {
          body: {
            productCode: p.code,
            ...(p.kind === "hour_block" ? { hours: Number(f.hours || 0) } : {}),
            ...(p.kind === "usage_package" ||
            (p.kind === "creative_extra" && p.billing === "one_time")
              ? { quantity: Number(f.quantity || 1) }
              : {}),
            ...(needsPrice ? { priceCents: toCents(f.price) ?? undefined } : {}),
            ...(p.kind === "tool_addon" ? { setupCents: toCents(f.setup) ?? undefined } : {}),
            ...(Object.keys(allowances).length ? { allowances } : {}),
            note: f.note,
            ...(f.written.trim() ? { writtenApproval: f.written.trim() } : {}),
          },
        });
        setF({ ...f, hours: "", price: "", setup: "", note: "", written: "", allowances: {} });
        await reload();
      },
      f.written.trim()
        ? "Added with their written approval."
        : "Proposed. Their owner approves it on their billing page.",
    );
  };
  const kinds = Object.keys(PRODUCT_KINDS) as (keyof typeof PRODUCT_KINDS)[];
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="propose-h">
      <h3 id="propose-h" style={{ margin: 0 }}>
        Offer something
      </h3>
      <p className="pb-muted" style={{ margin: 0 }}>
        Nothing is charged until their owner approves. Prepaid hours and usage are invoiced on
        approval and open once paid.
      </p>
      <Select
        label="What"
        value={f.productCode}
        onChange={(e) =>
          setF({
            ...f,
            productCode: e.target.value,
            price: "",
            setup: "",
            hours: "",
            allowances: {},
          })
        }
      >
        {kinds.map((k) => (
          <optgroup key={k} label={PRODUCT_KINDS[k]}>
            {data.catalog
              .filter((c) => c.kind === k)
              .map((c) => (
                <option key={c.code} value={c.code}>
                  {c.name} ({catalogPrice(c)})
                </option>
              ))}
          </optgroup>
        ))}
      </Select>
      {p?.description && (
        <p className="pb-muted" style={{ margin: 0 }}>
          {p.description}
        </p>
      )}
      {p?.kind === "digital_assistant" && rule && (
        <p style={{ margin: 0 }}>
          {rule.rule === "included"
            ? "Their plan includes this. Set custom allowances below, at no charge."
            : `An upgrade on their plan: ${formatMoney(rule.priceCents)} a month.`}
        </p>
      )}
      {p?.kind === "hour_block" && (
        <Field
          label="Hours"
          inputMode="numeric"
          hint={
            boughtBlock
              ? `Any number of hours, or a block of ${p.blockHours.join(", ")}, at ${formatMoney(p.hourlyRateCents ?? 0)} an hour.`
              : `Their first purchase is a block of ${p.blockHours.join(", ")} hours.`
          }
          value={f.hours}
          onChange={(e) => setF({ ...f, hours: e.target.value.replace(/\D/g, "") })}
        />
      )}
      {(p?.kind === "usage_package" ||
        (p?.kind === "creative_extra" && p.billing === "one_time")) && (
        <Field
          label="How many"
          inputMode="numeric"
          value={f.quantity}
          onChange={(e) => setF({ ...f, quantity: e.target.value.replace(/\D/g, "") })}
        />
      )}
      {needsPrice && p && (
        <Field
          label={p.kind === "tool_addon" ? "Monthly price ($)" : "Price ($)"}
          inputMode="decimal"
          hint={
            p.priceIsQuote
              ? "Custom quote."
              : p.priceMaxCents !== null
                ? `Between ${dollars(p.priceMinCents ?? 0)} and ${dollars(p.priceMaxCents)}.`
                : `At least ${dollars(p.priceMinCents ?? 0)}.`
          }
          value={f.price}
          onChange={(e) => setF({ ...f, price: e.target.value })}
        />
      )}
      {p?.kind === "tool_addon" && (
        <Field
          label="Implementation, one time ($)"
          inputMode="decimal"
          hint={`At least ${dollars(p.setupMinCents ?? 0)}.`}
          value={f.setup}
          onChange={(e) => setF({ ...f, setup: e.target.value })}
        />
      )}
      {p?.kind === "digital_assistant" && (
        <details>
          <summary>Custom allowances (optional)</summary>
          <div className="pb-grid">
            {Object.entries(p.allowances).map(([k, v]) => (
              <Field
                key={k}
                label={ALLOWANCES[k] ?? k}
                inputMode="numeric"
                hint={`Standard: ${v.toLocaleString("en-US")}`}
                value={f.allowances[k] ?? ""}
                onChange={(e) =>
                  setF({
                    ...f,
                    allowances: { ...f.allowances, [k]: e.target.value.replace(/\D/g, "") },
                  })
                }
              />
            ))}
          </div>
        </details>
      )}
      <Field
        label="Note (optional)"
        value={f.note}
        onChange={(e) => setF({ ...f, note: e.target.value })}
      />
      <Field
        label="Their written approval (optional)"
        hint="Only if they already approved in writing, such as a signed agreement. Quote it or say where it is."
        value={f.written}
        onChange={(e) => setF({ ...f, written: e.target.value })}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button pb-button--accent" disabled={act.busy || !p}>
          {f.written.trim() ? "Add it" : "Send for approval"}
        </button>
      </div>
    </form>
  );
}

function LogTime({
  slug,
  data,
  codes,
  reload,
}: {
  slug: string;
  data: Data;
  codes: string[];
  reload: () => Promise<void>;
}) {
  const act = useAction();
  const [f, setF] = useState({
    productCode: codes[0]!,
    minutes: "",
    workDate: today(),
    description: "",
  });
  const name = (code: string) => data.catalog.find((c) => c.code === code)?.name ?? code;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      const r = await api<{ remainingMinutes: number | null; overageMinutes: number }>(
        `/api/studio/orgs/${slug}/product-time`,
        {
          body: {
            productCode: f.productCode,
            minutes: Number(f.minutes || 0),
            workDate: f.workDate,
            description: f.description,
          },
        },
      );
      setF({ ...f, minutes: "", description: "" });
      await reload();
      return r.remainingMinutes === null ? "Logged." : `Logged. ${hours(r.remainingMinutes)} left.`;
    });
  };
  return (
    <form className="pb-card pb-stack" onSubmit={submit} noValidate aria-labelledby="ptime-h">
      <h3 id="ptime-h" style={{ margin: 0 }}>
        Log assistant or retainer time
      </h3>
      <p className="pb-muted" style={{ margin: 0 }}>
        Counted apart from the plan&apos;s studio hours. Prepaid hours can&apos;t go below zero:
        they buy more first.
      </p>
      <Select
        label="Against"
        value={f.productCode}
        onChange={(e) => setF({ ...f, productCode: e.target.value })}
      >
        {codes.map((c) => (
          <option key={c} value={c}>
            {name(c)}
          </option>
        ))}
      </Select>
      <div className="pb-grid">
        <Field
          label="Minutes"
          inputMode="numeric"
          value={f.minutes}
          onChange={(e) => setF({ ...f, minutes: e.target.value.replace(/\D/g, "") })}
        />
        <Field
          label="Date"
          type="date"
          value={f.workDate}
          onChange={(e) => setF({ ...f, workDate: e.target.value })}
        />
      </div>
      <Field
        label="What it was for"
        value={f.description}
        onChange={(e) => setF({ ...f, description: e.target.value })}
      />
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy}>
          Log the time
        </button>
      </div>
    </form>
  );
}
