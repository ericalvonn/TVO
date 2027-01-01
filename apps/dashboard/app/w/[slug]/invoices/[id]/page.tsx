"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { use, useState, type FormEvent } from "react";
import { WorkspacePage, useWs } from "@/components/Workspace";
import {
  Alert,
  Field,
  Messages,
  TextArea,
  formatDate,
  formatDay,
  formatMoney,
  useAction,
  useApi,
} from "@/components/ui";
import { api } from "@/lib/api";
import { INVOICE_STATUS, KIND_LABEL, dollars, toCents, type InvoiceDetail } from "@/lib/money";

interface Draft {
  title: string;
  memo: string;
  discountPercent: string;
  dueOn: string;
  lines: { description: string; quantity: string; unit: string }[];
}

const toDraft = (i: InvoiceDetail): Draft => ({
  title: i.title,
  memo: i.memo,
  discountPercent: String(i.discountPercent),
  dueOn: i.dueOn ?? "",
  lines: i.lines.length
    ? i.lines.map((l) => ({
        description: l.description,
        quantity: String(l.quantity),
        unit: dollars(l.unitCents),
      }))
    : [{ description: "", quantity: "1", unit: "" }],
});

function DraftEditor({ i, onSaved }: { i: InvoiceDetail; onSaved: (d: InvoiceDetail) => void }) {
  const ws = useWs();
  const act = useAction();
  const [f, setF] = useState<Draft>(() => toDraft(i));
  const setLine = (n: number, k: keyof Draft["lines"][number], v: string) =>
    setF({ ...f, lines: f.lines.map((l, j) => (j === n ? { ...l, [k]: v } : l)) });
  const subtotal = f.lines.reduce(
    (t, l) => t + Math.round((Number(l.quantity) || 0) * (toCents(l.unit) ?? 0)),
    0,
  );
  const discount = Math.round((subtotal * (Number(f.discountPercent) || 0)) / 100);
  const body = () => ({
    title: f.title,
    memo: f.memo,
    discountPercent: Number(f.discountPercent || 0),
    dueOn: f.dueOn || null,
    lines: f.lines
      .filter((l) => l.description.trim() || l.unit.trim())
      .map((l) => ({
        description: l.description,
        quantity: Number(l.quantity || 1),
        unitCents: toCents(l.unit) ?? 0,
      })),
  });
  const save = (e: FormEvent) => {
    e.preventDefault();
    void act.run(async () => {
      onSaved(
        await api<InvoiceDetail>(`/api/ws/${ws.slug}/invoices/${i.id}`, {
          method: "PATCH",
          body: body(),
        }),
      );
    }, "Saved.");
  };
  return (
    <form className="pb-card pb-stack" onSubmit={save} noValidate aria-labelledby="edit-h">
      <h2 id="edit-h" style={{ margin: 0 }}>
        What it&apos;s for
      </h2>
      <div className="pb-grid">
        <Field
          label="Title"
          value={f.title}
          onChange={(e) => setF({ ...f, title: e.target.value })}
        />
        {i.kind !== "estimate" && (
          <Field
            label="Due"
            type="date"
            value={f.dueOn}
            onChange={(e) => setF({ ...f, dueOn: e.target.value })}
          />
        )}
      </div>
      <fieldset style={{ border: 0, padding: 0, margin: 0 }} className="pb-stack">
        <legend style={{ fontWeight: 700, marginBottom: 4 }}>Lines</legend>
        {f.lines.map((l, n) => (
          <div key={n} className="pb-card pb-card--cream pb-stack">
            <Field
              label={`Line ${n + 1}: description`}
              value={l.description}
              onChange={(e) => setLine(n, "description", e.target.value)}
            />
            <div className="pb-grid">
              <Field
                label="Quantity"
                inputMode="decimal"
                value={l.quantity}
                onChange={(e) => setLine(n, "quantity", e.target.value)}
              />
              <Field
                label="Price each ($)"
                inputMode="decimal"
                value={l.unit}
                onChange={(e) => setLine(n, "unit", e.target.value)}
              />
            </div>
            {f.lines.length > 1 && (
              <div>
                <button
                  type="button"
                  className="pb-link-button"
                  onClick={() => setF({ ...f, lines: f.lines.filter((_, j) => j !== n) })}
                >
                  Remove line {n + 1}
                </button>
              </div>
            )}
          </div>
        ))}
        <div>
          <button
            type="button"
            className="pb-button pb-button--quiet"
            onClick={() =>
              setF({ ...f, lines: [...f.lines, { description: "", quantity: "1", unit: "" }] })
            }
          >
            Add a line
          </button>
        </div>
      </fieldset>
      <Field
        label="Discount (%)"
        inputMode="numeric"
        value={f.discountPercent}
        onChange={(e) => setF({ ...f, discountPercent: e.target.value.replace(/\D/g, "") })}
      />
      <TextArea
        label="Note to the customer"
        rows={3}
        hint="No card or account numbers."
        value={f.memo}
        onChange={(e) => setF({ ...f, memo: e.target.value })}
      />
      <dl className="pb-facts" style={{ margin: 0 }}>
        <dt>Subtotal</dt>
        <dd className="pb-num" style={{ textAlign: "left" }}>
          {formatMoney(subtotal)}
        </dd>
        {discount > 0 && (
          <>
            <dt>Discount</dt>
            <dd>−{formatMoney(discount)}</dd>
          </>
        )}
        <dt>Total</dt>
        <dd>
          <strong>{formatMoney(subtotal - discount)}</strong>
        </dd>
      </dl>
      <Messages error={act.error} done={act.done} />
      <div>
        <button type="submit" className="pb-button" disabled={act.busy}>
          Save the draft
        </button>
      </div>
    </form>
  );
}

function InvoicePage({ id }: { id: string }) {
  const ws = useWs();
  const router = useRouter();
  const r = useApi<InvoiceDetail>(`/api/ws/${ws.slug}/invoices/${id}`);
  const act = useAction();
  const [deposit, setDeposit] = useState("50");
  const i = r.data;
  if (r.error)
    return (
      <Alert kind="error">
        {r.error.message} <Link href={`${ws.base}/invoices`}>Back to invoices</Link>
      </Alert>
    );
  if (!i) return <p role="status">Loading…</p>;
  const label = KIND_LABEL[i.kind];
  const name = i.number ?? `Draft ${label.toLowerCase()}`;
  const send = () =>
    void act.run(async () => {
      if (!i.contact.email) throw new Error("no email");
      const out = await api<{ number: string }>(`/api/ws/${ws.slug}/invoices/${i.id}/send`, {
        body: {},
      });
      await r.reload();
      return `${out.number} is on its way to ${i.contact.email}.`;
    });
  return (
    <div className="pb-stack">
      <p style={{ margin: 0 }}>
        <Link href={`${ws.base}/invoices`}>← All invoices and estimates</Link>
      </p>
      <h1 style={{ marginBottom: 0 }}>
        {name}
        {i.title && `: ${i.title}`}
      </h1>
      <p className="pb-row" style={{ margin: 0 }}>
        <span
          className={
            i.status === "paid" || i.status === "accepted"
              ? "pb-badge pb-badge--shared"
              : i.overdue
                ? "pb-badge pb-badge--warn"
                : "pb-badge"
          }
        >
          {i.overdue ? "Past due" : INVOICE_STATUS[i.status]}
        </span>
        {i.disputed && <span className="pb-badge pb-badge--warn">Disputed</span>}
        {i.refundedCents > 0 && <span>{formatMoney(i.refundedCents)} refunded</span>}
        {i.refunded && <span>Payment refunded, due again</span>}
        <span>
          {label} for <Link href={`${ws.base}/contacts/${i.contact.id}`}>{i.contact.name}</Link>
          {i.contact.email ? ` (${i.contact.email})` : ""}
        </span>
      </p>
      <Messages error={act.error} done={act.done} />
      {i.status === "draft" && !i.contact.email && (
        <Alert kind="info">
          Add an email address to {i.contact.name}&apos;s record before sending.
        </Alert>
      )}

      {i.status === "draft" ? (
        <DraftEditor key={i.id} i={i} onSaved={r.setData} />
      ) : (
        <section className="pb-card pb-stack" aria-labelledby="lines-h">
          <h2 id="lines-h" style={{ margin: 0 }}>
            {formatMoney(i.totalCents)}
            {i.dueOn && i.kind !== "estimate" && (
              <span className="pb-muted" style={{ fontSize: "1rem" }}>
                {" "}
                due {formatDay(i.dueOn)}
              </span>
            )}
          </h2>
          <table className="pb-table pb-table--stack">
            <thead>
              <tr>
                <th scope="col">Description</th>
                <th scope="col" className="pb-num">
                  Quantity
                </th>
                <th scope="col" className="pb-num">
                  Each
                </th>
                <th scope="col" className="pb-num">
                  Amount
                </th>
              </tr>
            </thead>
            <tbody>
              {i.lines.map((l) => (
                <tr key={l.id}>
                  <td data-label="Description">{l.description}</td>
                  <td data-label="Quantity" className="pb-num">
                    {l.quantity}
                  </td>
                  <td data-label="Each" className="pb-num">
                    {formatMoney(l.unitCents)}
                  </td>
                  <td data-label="Amount" className="pb-num">
                    {formatMoney(l.amountCents ?? 0)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {i.discountCents > 0 && (
            <p style={{ margin: 0 }}>
              Discount ({i.discountPercent}%): −{formatMoney(i.discountCents)}
            </p>
          )}
          {i.amountPaidCents > 0 && i.status !== "paid" && (
            <p style={{ margin: 0 }}>Paid so far: {formatMoney(i.amountPaidCents)}</p>
          )}
          {i.memo && <p style={{ margin: 0 }}>{i.memo}</p>}
        </section>
      )}

      {i.customerLink && (
        <div className="pb-field">
          <label htmlFor="link">Customer&apos;s link</label>
          <span className="pb-hint">
            Anyone with this link can see the {label.toLowerCase()}
            {i.kind === "estimate" ? " and accept it" : " and pay it"}. It was emailed to them.
          </span>
          <input
            id="link"
            className="pb-input"
            readOnly
            value={i.customerLink}
            onFocus={(e) => e.currentTarget.select()}
          />
        </div>
      )}

      {i.status === "draft" && i.contact.email && i.lines.length === 0 && (
        <p className="pb-hint" id="send-hint" style={{ margin: 0 }}>
          Add at least one line and save the draft, then you can send it.
        </p>
      )}
      <div className="pb-row">
        {i.status === "draft" && (
          <>
            <button
              type="button"
              className="pb-button pb-button--accent"
              disabled={act.busy || !i.contact.email || i.lines.length === 0}
              aria-describedby={i.contact.email && i.lines.length === 0 ? "send-hint" : undefined}
              onClick={send}
            >
              Send the {label.toLowerCase()} to {i.contact.name}
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy}
              onClick={() =>
                window.confirm(`Delete this draft ${label.toLowerCase()}?`) &&
                void act.run(async () => {
                  await api(`/api/ws/${ws.slug}/invoices/${i.id}`, { method: "DELETE" });
                  router.push(`${ws.base}/invoices`);
                })
              }
            >
              Delete the draft
            </button>
          </>
        )}
        {i.kind === "estimate" && i.status === "sent" && (
          <>
            <button
              type="button"
              className="pb-button"
              disabled={act.busy}
              onClick={() =>
                void act.run(async () => {
                  r.setData(
                    await api<InvoiceDetail>(`/api/ws/${ws.slug}/invoices/${i.id}/answer`, {
                      body: { accept: true },
                    }),
                  );
                }, "Marked accepted.")
              }
            >
              They accepted
            </button>
            <button
              type="button"
              className="pb-button pb-button--quiet"
              disabled={act.busy}
              onClick={() =>
                void act.run(async () => {
                  r.setData(
                    await api<InvoiceDetail>(`/api/ws/${ws.slug}/invoices/${i.id}/answer`, {
                      body: { accept: false },
                    }),
                  );
                }, "Marked declined.")
              }
            >
              They declined
            </button>
          </>
        )}
        {i.status === "sent" && (
          <button
            type="button"
            className="pb-button pb-button--danger"
            disabled={act.busy}
            onClick={() =>
              window.confirm(`Void ${name}? The customer's link will say it's no longer due.`) &&
              void act.run(async () => {
                r.setData(
                  await api<InvoiceDetail>(`/api/ws/${ws.slug}/invoices/${i.id}/void`, {
                    body: {},
                  }),
                );
              }, `${name} is void.`)
            }
          >
            Void {name}
          </button>
        )}
      </div>

      {i.kind === "estimate" &&
        i.status === "accepted" &&
        !i.related.some((x) => x.kind !== "estimate") && (
          <form
            className="pb-card pb-stack"
            noValidate
            aria-labelledby="convert-h"
            onSubmit={(e) => {
              e.preventDefault();
              void act.run(async () => {
                const out = await api<{ invoiceId: string; depositId: string | null }>(
                  `/api/ws/${ws.slug}/invoices/${i.id}/convert`,
                  { body: { depositPercent: Number(deposit || 0) } },
                );
                router.push(`${ws.base}/invoices/${out.depositId ?? out.invoiceId}`);
              });
            }}
          >
            <h2 id="convert-h" style={{ margin: 0 }}>
              Turn it into an invoice
            </h2>
            <Field
              label="Deposit up front (%)"
              hint="0 for no deposit. The deposit becomes its own invoice; the rest is invoiced separately."
              inputMode="numeric"
              value={deposit}
              onChange={(e) => setDeposit(e.target.value.replace(/\D/g, ""))}
            />
            <div>
              <button type="submit" className="pb-button pb-button--accent" disabled={act.busy}>
                Make the invoice{Number(deposit) > 0 ? "s" : ""}
              </button>
            </div>
          </form>
        )}

      {i.related.length > 0 && (
        <section aria-labelledby="rel-h">
          <h2 id="rel-h">Related</h2>
          <ul className="pb-list">
            {i.related.map((x) => (
              <li key={x.id}>
                <Link href={`${ws.base}/invoices/${x.id}`}>{x.number ?? `Draft ${x.kind}`}</Link>{" "}
                <span className="pb-muted">
                  ({KIND_LABEL[x.kind as "invoice"]}, {formatMoney(x.totalCents)},{" "}
                  {INVOICE_STATUS[x.status as "sent"]?.toLowerCase()})
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}

      {i.payments.length > 0 && (
        <section aria-labelledby="pay-h">
          <h2 id="pay-h">Payments</h2>
          <ul className="pb-list">
            {i.payments.map((p) => (
              <li key={p.id}>
                {formatMoney(p.amountCents)}:{" "}
                {p.status === "succeeded"
                  ? `paid ${formatDate(p.succeededAt ?? p.createdAt)}`
                  : p.status === "pending"
                    ? "payment page opened, not paid yet"
                    : p.status === "refunded"
                      ? "returned in full"
                      : "not paid"}
                {p.status === "succeeded" &&
                  p.refundedCents > 0 &&
                  `, ${formatMoney(p.refundedCents)} refunded`}
                {p.dispute?.status === "open" && (
                  <>
                    . <strong>Disputed</strong> ({formatMoney(p.dispute.amountCents)}) on{" "}
                    {formatDate(p.dispute.openedAt)}. Answer it in your Stripe dashboard
                    {p.dispute.respondBy && ` by ${formatDate(p.dispute.respondBy)}`}.
                  </>
                )}
                {p.dispute?.status === "won" && ". Dispute closed, and you kept the money."}
                {p.dispute?.status === "lost" &&
                  `. Dispute lost, ${formatMoney(p.dispute.amountCents)} returned to the customer.`}
              </li>
            ))}
          </ul>
          <p className="pb-muted">
            Payments are marked paid only when the payment processor confirms them. Refunds are made
            in the processor&apos;s dashboard.
          </p>
        </section>
      )}
    </div>
  );
}

export default function Page({ params }: { params: Promise<{ slug: string; id: string }> }) {
  const { slug, id } = use(params);
  return (
    <WorkspacePage slug={slug}>
      <InvoicePage id={id} />
    </WorkspacePage>
  );
}
