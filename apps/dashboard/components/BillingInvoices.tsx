"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { BILLING_KINDS, today, type Billing, type BillingInvoice } from "@/lib/money";
import { EmptyState, Messages, formatDay, formatMoney, useAction } from "./ui";

/** Proof & Batter's invoices to one organization, for the owner (pay) or the studio (void, mark paid). */
export function BillingInvoices({
  invoices,
  record,
  heading,
  level = 3,
  onPay,
  studio,
}: {
  invoices: BillingInvoice[];
  record: Billing["record"];
  heading: string;
  /** h2 on a page of its own, h3 inside the studio's Billing section. */
  level?: 2 | 3;
  onPay?: (i: BillingInvoice) => void;
  studio?: { slug: string; reload: () => Promise<void> };
}) {
  const act = useAction();
  const [open, setOpen] = useState<string | null>(null);
  const studioAction = (i: BillingInvoice, what: "void" | "mark-paid") => {
    if (!studio) return;
    const text =
      what === "void"
        ? window.prompt(`Why is ${i.number} being voided?`)
        : window.prompt(`How was ${i.number} paid? (for example, check 1042)`);
    if (!text) return;
    void act.run(
      async () => {
        await api(`/api/studio/orgs/${studio.slug}/billing-invoices/${i.id}/${what}`, {
          body: what === "void" ? { reason: text } : { paidOn: today(), note: text },
        });
        await studio.reload();
      },
      what === "void" ? `${i.number} voided.` : `${i.number} marked paid.`,
    );
  };
  return (
    <section className="pb-stack" aria-labelledby="binv-h">
      {level === 2 ? (
        <h2 id="binv-h" style={{ marginBottom: 0 }}>
          {heading}
        </h2>
      ) : (
        <h3 id="binv-h" style={{ marginBottom: 0 }}>
          {heading}
        </h3>
      )}
      <p className="pb-muted" style={{ margin: 0 }}>
        {record.paid} paid ({record.onTime} on time)
        {record.open > 0 &&
          ` · ${record.open} open, ${formatMoney(record.openCents)}${record.overdue ? `, ${record.overdue} past due` : ""}`}
      </p>
      <Messages error={act.error} done={act.done} />
      {invoices.length === 0 ? (
        <EmptyState title="No invoices yet" />
      ) : (
        <table className="pb-table pb-table--stack">
          <thead>
            <tr>
              <th scope="col">Invoice</th>
              <th scope="col">For</th>
              <th scope="col">Due</th>
              <th scope="col" className="pb-num">
                Amount
              </th>
              <th scope="col">Status</th>
              <th scope="col">
                <span className="pb-sr">Actions</span>
              </th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((i) => (
              <tr key={i.id}>
                <td data-label="Invoice">
                  <button
                    type="button"
                    className="pb-link-button"
                    aria-expanded={open === i.id}
                    onClick={() => setOpen(open === i.id ? null : i.id)}
                  >
                    {i.number}
                  </button>
                  {open === i.id && (
                    <ul className="pb-muted" style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                      {i.lines.map((l, n) => (
                        <li key={n}>
                          {l.description}: {formatMoney(l.amountCents)}
                        </li>
                      ))}
                    </ul>
                  )}
                </td>
                <td data-label="For">
                  {BILLING_KINDS[i.kind]}
                  {i.periodStart && i.periodEnd && (
                    <span className="pb-muted">
                      {" "}
                      ({formatDay(i.periodStart)} to {formatDay(i.periodEnd)})
                    </span>
                  )}
                </td>
                <td data-label="Due">{formatDay(i.dueOn)}</td>
                <td data-label="Amount" className="pb-num">
                  {formatMoney(i.totalCents)}
                </td>
                <td data-label="Status">
                  {i.disputed && (
                    <>
                      <span className="pb-badge pb-badge--warn">Disputed</span>{" "}
                    </>
                  )}
                  {i.status === "paid" ? (
                    <span className="pb-badge pb-badge--shared">
                      Paid {i.paidOn && formatDay(i.paidOn)}
                    </span>
                  ) : i.status === "void" ? (
                    <span className="pb-badge">Void</span>
                  ) : i.overdue ? (
                    <span className="pb-badge pb-badge--warn">Past due</span>
                  ) : (
                    <span className="pb-badge">Open</span>
                  )}
                  {i.refundedCents > 0 && (
                    <span className="pb-muted"> {formatMoney(i.refundedCents)} refunded</span>
                  )}
                  {i.refunded && <span className="pb-muted"> Payment refunded, due again</span>}
                </td>
                <td>
                  {i.status === "open" && onPay && (
                    <button
                      type="button"
                      className="pb-button pb-button--accent"
                      onClick={() => onPay(i)}
                    >
                      Pay {formatMoney(i.totalCents)}
                    </button>
                  )}
                  {i.status === "open" && studio && (
                    <span className="pb-row">
                      <button
                        type="button"
                        className="pb-link-button"
                        disabled={act.busy}
                        onClick={() => studioAction(i, "mark-paid")}
                      >
                        Mark {i.number} paid
                      </button>
                      <button
                        type="button"
                        className="pb-link-button"
                        disabled={act.busy}
                        onClick={() => studioAction(i, "void")}
                      >
                        Void {i.number}
                      </button>
                    </span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
